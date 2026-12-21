/// Figaro Batch Sequencer — the relay of the batch path.
///
/// Collects signed protocol operations via HTTP, assembles batches on a
/// timer, proves them with the prover `SP1_PROVER` names, and submits
/// resolution transactions to FigaroBatchVerifier at `RPC_URL`.
///
/// Against a FigaroBatchVerifier bound to `MockSP1Verifier` the mock prover
/// suffices. Against one bound to a real SP1 verifier (one routed verifier
/// that names its circuit, `VERIFIER_HASH()`; the batch verifier refuses a
/// gateway), set SP1_PROVER=cpu so the
/// sequencer self-proves with the local SP1 prover, or SP1_PROVER=network to
/// buy the proof from the Succinct Prover Network (the relay operator pays;
/// liveness only — the proof still verifies against the vkey).
use std::sync::Arc;
use std::time::Duration;

use alloy_primitives::Address;
use tokio::sync::RwLock;
use tokio::time;
use tracing::{error, info, warn};

use figaro_sequencer::api::{self, AppState, FailureLog};
use figaro_sequencer::assembler::AssemblerConfig;
use figaro_sequencer::batch_loop;
use figaro_sequencer::gas;
use figaro_sequencer::mempool::Mempool;
use figaro_sequencer::payment::{self, PaymentGate};
use figaro_sequencer::prover;
use figaro_sequencer::state::{StateMirror, StateStore};
use figaro_sequencer::submitter::{self, FundingGate, SubmitterConfig};

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}

/// `key` read as a `T`, `default` when unset: the relay's one reader of a
/// configured value. A value that does not parse stops the relay naming the
/// variable.
fn env_parsed<T>(key: &str, default: &str) -> T
where
    T: std::str::FromStr,
    T::Err: std::fmt::Debug,
{
    env_or(key, default)
        .parse()
        .unwrap_or_else(|e| panic!("invalid {key}: {e:?}"))
}

/// A contract address from `key`, the zero address (none configured) when
/// unset.
fn env_address(key: &str) -> Address {
    env_parsed(key, "0x0000000000000000000000000000000000000000")
}

#[tokio::main]
async fn main() {
    // `sequencer --vkey`: print the fingerprint of the guest this binary
    // embeds — the value a FigaroBatchVerifier deploy takes as
    // SP1_PROGRAM_VKEY — and stop. The batch e2e deploys its verifier with
    // this; an operator compares it with the deployed verifier's before a
    // 7-minute wrap, though the startup check below does that too.
    if std::env::args().any(|a| a == "--vkey") {
        match prover::embedded_vkey().await {
            Ok(vkey) => {
                println!("SP1_PROGRAM_VKEY={vkey:?}");
                return;
            }
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(2);
            }
        }
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                // Two targets: the library's modules log as
                // `figaro_sequencer`, this binary (startup, every refusal to
                // start, the batch loop) as `sequencer`.
                .unwrap_or_else(|_| "figaro_sequencer=info,sequencer=info".into()),
        )
        .init();

    // ── Configuration from environment ────────────────────────────
    let rpc_url = env_or("RPC_URL", "http://127.0.0.1:8545");
    // The chain id is the RPC's answer, read once: the domain every signature is checked under is
    // the chain the relay actually talks to, never a configured number that could name another.
    let chain_id: u64 = match submitter::read_chain_id(&rpc_url).await {
        Ok(id) => id,
        Err(reason) => {
            error!(%reason, "refusing to start: the chain id could not be read from RPC_URL");
            std::process::exit(2);
        }
    };
    let verifier_addr: Address = env_address("BATCH_VERIFIER_ADDRESS");
    let verifying_contract: Address = env_address("FIGARO_CORE_ADDRESS");
    let verifying_contract =
        match submitter::verifying_contract_for(verifier_addr, verifying_contract) {
            Ok(address) => address,
            Err(reason) => {
                error!(%reason, "refusing to start");
                std::process::exit(2);
            }
        };
    let private_key =
        match submitter::signing_key_from_env(std::env::var("SEQUENCER_PRIVATE_KEY").ok()) {
            Ok(key) => key,
            Err(reason) => {
                error!(%reason, "refusing to start");
                std::process::exit(2);
            }
        };
    // Read here so that a misspelled name stops the relay before it takes an
    // operation, not at its first batch.
    if let Err(reason) = prover::prover_backend().and(prover::proof_mode().map(|_| ())) {
        error!(%reason, "refusing to start");
        std::process::exit(2);
    }
    let listen_addr = env_or("LISTEN_ADDR", "0.0.0.0:3001");
    let batch_interval: u64 = env_parsed("BATCH_INTERVAL_SECS", "10");
    let max_ops: usize = env_parsed("MAX_BATCH_OPS", "100");
    // The chain's cap on one transaction's gas (EIP-7825's 2^24 by default);
    // a chain without it is told so here. The block's limit is read live.
    let settle_gas_cap: u64 =
        env_parsed("SETTLE_GAS_CAP", &gas::DEFAULT_SETTLE_GAS_CAP.to_string());
    if settle_gas_cap < gas::MIN_SETTLE_GAS_CAP {
        error!(
            %settle_gas_cap,
            least = gas::MIN_SETTLE_GAS_CAP,
            "refusing to start: SETTLE_GAS_CAP is below what a settle of one position costs; every operation would be unfit"
        );
        std::process::exit(2);
    }
    // Public-endpoint bounds: queue caps + per-request body cap.
    let mempool_max_ops: usize = env_parsed("MEMPOOL_MAX_OPS", "10000");
    // How long an operation batch formation deferred waits, from its first
    // deferral, before it is dead-lettered (`mempool::DEFAULT_DEFER_WINDOW`).
    let defer_window_secs: u64 = env_parsed(
        "DEFER_WINDOW_SECS",
        &figaro_sequencer::mempool::DEFAULT_DEFER_WINDOW
            .as_secs()
            .to_string(),
    );
    let max_body_bytes: usize = env_parsed("MAX_BODY_BYTES", "1048576");
    let request_timeout_secs: u64 = env_parsed("REQUEST_TIMEOUT_SECS", "10");
    let max_in_flight: usize = env_parsed("MAX_IN_FLIGHT", "256");
    let submits_per_minute_per_ip: u32 = env_parsed("SUBMITS_PER_MINUTE_PER_IP", "60");
    // The page origins allowed to submit from a browser; none by default.
    let browser_submit_origins = match api::parse_browser_submit_origins(
        std::env::var("BROWSER_SUBMIT_ORIGINS").ok().as_deref(),
    ) {
        Ok(origins) => origins,
        Err(reason) => {
            error!(%reason, "refusing to start");
            std::process::exit(2);
        }
    };
    // The state behind the verifier's root, kept across restarts. The
    // default names the chain and the verifier, so two deployments never
    // share a file. `STATE_PATH=` (empty) keeps it in memory only: a restart
    // then holds nothing, and against a verifier past genesis refuses to
    // start.
    let state_path = env_or(
        "STATE_PATH",
        &format!("sequencer-state-{chain_id}-{verifier_addr:#x}.json"),
    );
    // The RPC URL is never logged: a provider's URL carries its key.
    info!(%chain_id, ?verifier_addr, ?verifying_contract, %listen_addr, %batch_interval, %max_ops, %settle_gas_cap, %mempool_max_ops, %defer_window_secs, %max_body_bytes, %state_path, "Starting Figaro sequencer");

    // ── Initialize components ─────────────────────────────────────
    let mempool = Mempool::with_cap(chain_id, verifying_contract, mempool_max_ops)
        .with_defer_window(Duration::from_secs(defer_window_secs));
    let (state_store, kept_state) =
        match StateStore::open((!state_path.is_empty()).then(|| state_path.clone().into())).await {
            Ok(opened) => opened,
            Err(reason) => {
                error!(%reason, "refusing to start");
                std::process::exit(2);
            }
        };
    let mut state_mirror = match kept_state {
        Some(snapshot) => StateMirror::from_snapshot(snapshot),
        None => StateMirror::genesis(),
    };
    // Batches this relay has landed since it started, for `/status`.
    let batch_count = Arc::new(RwLock::new(0u64));

    // The verifier pins one guest fingerprint, immutably. A relay that
    // embeds any other guest makes proofs it refuses — every batch would
    // revert ProofInvalid after minutes of proving. Compared here, once,
    // before anything is queued: a mismatch is a refusal to start, with
    // both values printed. A verifier that cannot be read is not a
    // verdict (it may not be deployed yet); the state-root check below
    // warns the same way.
    //
    // The fingerprint is derived whether or not a verifier is configured: it
    // is what this relay proves with, and `/status` serves it so a wallet can
    // make the same comparison before it sends anything.
    let embedded_vkey = match prover::embedded_vkey().await {
        Ok(vkey) => vkey,
        Err(e) => {
            error!(%e, "refusing to start: the embedded guest fingerprint could not be derived");
            std::process::exit(2);
        }
    };
    if verifier_addr != Address::ZERO {
        match submitter::read_program_vkey(&rpc_url, verifier_addr).await {
            Ok(pinned) if embedded_vkey == pinned => {
                info!(vkey = ?pinned, "Guest fingerprint matches the verifier's programVKey");
            }
            Ok(pinned) => {
                error!(
                    embedded = ?embedded_vkey,
                    ?pinned,
                    ?verifier_addr,
                    "refusing to start: this binary's guest fingerprint is not the one the verifier pins — rebuild from the recipe that produced the verifier's, or deploy a verifier for this guest"
                );
                std::process::exit(2);
            }
            Err(e) => {
                warn!(%e, "Could not read the verifier's programVKey (verifier may not be deployed yet)");
            }
        }
    }

    // The cap is the bound a batch-path process is admitted under and the
    // bound an operation is judged unfit by, while a tick plans under the
    // block's limit with headroom: a cap at or past that headroom would
    // admit a process whose resolve no tick could settle and never
    // dead-letter it, so the relay refuses such a cap at startup. A chain
    // whose limit later falls below the cap holds such a batch until the
    // limit returns.
    let settle_gas_cap_checked = match submitter::read_block_gas_limit(&rpc_url).await {
        Ok(block_gas_limit)
            if settle_gas_cap > gas::settle_gas_budget(block_gas_limit, u64::MAX) =>
        {
            error!(
                %settle_gas_cap,
                %block_gas_limit,
                most = gas::settle_gas_budget(block_gas_limit, u64::MAX),
                "refusing to start: SETTLE_GAS_CAP is not below 95 percent of the chain's block gas limit"
            );
            std::process::exit(2);
        }
        Ok(block_gas_limit) => {
            info!(%settle_gas_cap, %block_gas_limit, "The settle cap sits under the chain's block gas limit with headroom");
            true
        }
        Err(e) => {
            warn!(%e, "Could not read the block gas limit at startup; the cap is checked against it on the first tick that reads the block");
            false
        }
    };

    // The verifier holds a root; a bond committed on the batch path is
    // refunded only by a batch built on the state behind it. This relay
    // builds on a state it holds whose root is the verifier's, and on no
    // other: holding none, it refuses to start, the way a relay with
    // another guest does. A verifier that cannot be read is not a verdict
    // (it may not be deployed yet); the batch loop asks again before every
    // batch.
    //
    // A relay holding nothing rebuilds the state behind the verifier's root
    // from the chain alone (`REBUILD_FROM_CHAIN=1`): every landed batch
    // carries its operation stream, so the replay needs no other relay, file
    // or call trace. `REBUILD_FROM_BLOCK` is where the verifier's logs begin
    // (its deployment block; 0 reads from genesis). The rebuilt state is kept
    // before the relay starts on it, and the check below holds it to the
    // verifier's root like any other start.
    if env_or("REBUILD_FROM_CHAIN", "") == "1" {
        if verifier_addr == Address::ZERO {
            error!("refusing to start: REBUILD_FROM_CHAIN needs BATCH_VERIFIER_ADDRESS");
            std::process::exit(2);
        }
        let from_block: u64 = env_parsed("REBUILD_FROM_BLOCK", "0");
        match figaro_sequencer::rebuild::rebuild_from_chain(
            &rpc_url,
            verifier_addr,
            from_block,
            chain_id,
        )
        .await
        {
            Ok(rebuilt) => {
                if let Err(e) = state_store.keep(rebuilt.root, &rebuilt.state).await {
                    error!(%e, %state_path, "refusing to start: the rebuilt state could not be kept");
                    std::process::exit(2);
                }
                state_mirror = StateMirror::from_snapshot(rebuilt.state);
                info!(root = ?rebuilt.root, batches = rebuilt.batches, from_block, "Rebuilt the state behind the verifier's root from the chain");
            }
            Err(reason) => {
                error!(%reason, "refusing to start: the state could not be rebuilt from the chain; nothing was written");
                std::process::exit(2);
            }
        }
    }

    if verifier_addr != Address::ZERO {
        match submitter::read_state_root(&rpc_url, verifier_addr).await {
            Ok(root) => {
                if batch_loop::step_to(root, &state_mirror, &state_store, &batch_count).await {
                    info!(
                        ?root,
                        "This relay holds the state behind the verifier's root"
                    );
                } else {
                    error!(
                        on_chain_root = ?root,
                        local_root = ?state_mirror.state_root().await,
                        held_next = ?state_store.next_roots().await,
                        %state_path,
                        "refusing to start: this relay does not hold the state behind the verifier's root — start it on the state file (STATE_PATH) of the relay that built the verifier's last batch, or with REBUILD_FROM_CHAIN=1 to rebuild that state from the verifier's logs"
                    );
                    std::process::exit(2);
                }
            }
            Err(e) => {
                warn!(%e, "Could not read on-chain state root (verifier may not be deployed yet)");
            }
        }
    }

    let submitter_config = SubmitterConfig {
        chain_id,
        rpc_url: rpc_url.clone(),
        verifier_address: verifier_addr,
        private_key,
    };

    let assembler_config = AssemblerConfig {
        max_ops,
        settle_gas_cap,
        settle_gas_cap_checked,
        interval_secs: batch_interval,
    };

    // The funding gate reads bonds as balance and allowance to the verifier;
    // without a verifier (prove-only dry run) nothing is read.
    let funding = (verifier_addr != Address::ZERO).then(|| FundingGate {
        rpc_url: rpc_url.clone(),
        verifier: verifier_addr,
        chain_id,
    });
    let loop_funding = funding.clone();

    // What each order pays, and to whom. The recipients are the operator's
    // configuration, the addresses the site's build and the SDK name; without
    // them the relay carries no commit, since a batch would land with its fee
    // unpaid.
    let recipients = [
        ("DAO_ADDRESS", env_address("DAO_ADDRESS")),
        ("FOUNDER_ADDRESS", env_address("FOUNDER_ADDRESS")),
        ("KEY_REGISTRY_ADDRESS", env_address("KEY_REGISTRY_ADDRESS")),
    ];
    let set = recipients
        .iter()
        .filter(|(_, address)| *address != Address::ZERO)
        .count();
    if set != 0 && set != recipients.len() {
        let missing: Vec<&str> = recipients
            .iter()
            .filter(|(_, address)| *address == Address::ZERO)
            .map(|(name, _)| *name)
            .collect();
        error!(
            ?missing,
            "refusing to start: the order payment is configured in part"
        );
        std::process::exit(2);
    }
    let operator = match submitter::operator_of(&submitter_config.private_key) {
        Ok(operator) => operator,
        Err(reason) => {
            error!(%reason, "refusing to start");
            std::process::exit(2);
        }
    };
    let payments = (funding.is_some() && set == recipients.len()).then(|| PaymentGate {
        rpc_url: rpc_url.clone(),
        operator,
        dao: recipients[0].1,
        founder: recipients[1].1,
        key_registry: recipients[2].1,
        delegation_manager: payment::DELEGATION_MANAGER,
        balance_enforcer: payment::NATIVE_BALANCE_CHANGE_ENFORCER,
        base_fee_headroom_pct: env_parsed("BASE_FEE_HEADROOM_PCT", "100"),
        landing_secs: env_parsed("LANDING_SECS", "3600"),
    });
    match &payments {
        // The operator's account draws the allowances and lands the batch
        // through its own `execute`; the contracts it calls must be there.
        Some(gate) => match payment::missing_code(gate).await {
            Ok(missing) if missing.is_empty() => {
                info!(%operator, "Orders pay their fee and their share of the gas through this relay's operator account");
            }
            Ok(missing) => {
                error!(
                    ?missing,
                    "refusing to start: these accounts hold no code — the operator's own account needs EIP-7702 code with ERC-7579's execute, and the chain the Delegation Framework v1.3.0"
                );
                std::process::exit(2);
            }
            Err(e) => {
                warn!(%e, "Could not read the operator account's code");
            }
        },
        None if funding.is_some() => {
            warn!("No order payment configured (DAO_ADDRESS, FOUNDER_ADDRESS, KEY_REGISTRY_ADDRESS): this relay takes resolves and attestations, and no commitment");
        }
        None => {}
    }

    // ── Spawn batch loop ──────────────────────────────────────────
    let failures = FailureLog::default();
    let loop_mempool = mempool.clone();
    let loop_state = state_mirror.clone();
    let loop_state_store = state_store.clone();
    let loop_batch_count = batch_count.clone();
    let loop_failures = failures.clone();

    let relay = batch_loop::Relay {
        mempool: loop_mempool,
        state_mirror: loop_state,
        state_store: loop_state_store,
        batch_count: loop_batch_count,
        failures: loop_failures,
        config: assembler_config,
        submitter_config,
        funding: loop_funding,
        payments: payments.clone(),
        chain_id,
        verifying_contract,
        prove: batch_loop::sp1_prove,
    };
    // Main batch loop: on every tick, drain the mempool, assemble a batch,
    // prove it, and submit it to the on-chain verifier (`batch_loop::tick`).
    tokio::spawn(async move {
        let mut ticker = time::interval(Duration::from_secs(relay.config.interval_secs));
        let mut memory = batch_loop::TickMemory::new(&relay.config);
        loop {
            ticker.tick().await;
            // The tick has logged why the relay must stop.
            if batch_loop::tick(&relay, &mut memory).await.is_err() {
                std::process::exit(2);
            }
        }
    });

    // ── Start HTTP server ─────────────────────────────────────────
    let app_state = AppState {
        mempool,
        state_mirror,
        batch_count,
        failures,
        funding,
        payments,
        identity: api::RelayIdentity {
            chain_id,
            batch_verifier: verifier_addr,
            program_vkey: embedded_vkey,
            browser_submit_origins: browser_submit_origins.clone(),
        },
    };

    let app = api::router(
        app_state,
        api::ApiConfig {
            max_body_bytes,
            request_timeout: Duration::from_secs(request_timeout_secs),
            max_in_flight,
            submits_per_minute_per_ip,
        },
    );

    let listener = tokio::net::TcpListener::bind(&listen_addr)
        .await
        .expect("failed to bind");

    info!(%listen_addr, %request_timeout_secs, %max_in_flight, %submits_per_minute_per_ip, ?browser_submit_origins, "HTTP server listening");
    // Connect info carries the client address the per-IP limit keys on.
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await
    .expect("server error");
}
