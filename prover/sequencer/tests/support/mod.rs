//! What the relay's unit tests (`src/`, under `cfg(test)`) and its
//! integration tests (`tests/sequencer.rs`) both build. Integration tests
//! cannot reach a `cfg(test)` item of the crate, and the crate's unit tests
//! cannot share types with a crate that depends on it, so both include this
//! one file: `tests/sequencer.rs` as `mod support`, `src/lib.rs` by path
//! under `cfg(test)`. It is compiled into each test binary and into no build
//! of the relay. The crate's own tests name the crate `figaro_sequencer`, as
//! the integration tests do (`src/lib.rs`).

use alloy_primitives::{address, Address, Bytes, B256, U256};
use axum::body::Body;
use axum::http::{Request, StatusCode};
use figaro_kernel::types::{Commitment, KernelOp, Signature};
use figaro_sequencer::api::{AppState, FailureLog, RelayIdentity};
use figaro_sequencer::mempool::{Mempool, PendingOp};
use figaro_sequencer::state::StateMirror;
use figaro_sequencer::submitter::FundingGate;
use figaro_test_support::{
    domain, make_signing_key, sign_resolve, zero_signature, BUYER_KEY, CHAIN_ID, CORE,
};
use tower::util::ServiceExt;

/// An RPC URL nothing listens at: a gate built on it is never read, or its
/// read fails.
pub const UNREACHABLE_RPC: &str = "http://127.0.0.1:1";

/// An RPC URL nothing listens at whose path holds an access key, as a hosted
/// node's does: no text the relay writes carries it.
pub const KEYED_UNREACHABLE_RPC: &str = "http://127.0.0.1:1/v2/SECRETKEY";

/// The guest fingerprint a test relay serves.
pub const TEST_VKEY: B256 = B256::repeat_byte(0x5a);

/// The identity a test relay serves: its chain, the verifier it was started
/// with and the guest fingerprint it proves with.
pub const TEST_IDENTITY: RelayIdentity = RelayIdentity {
    chain_id: CHAIN_ID,
    batch_verifier: CORE,
    program_vkey: TEST_VKEY,
    browser_submit_origins: Vec::new(),
};

/// A relay's state behind its router: an empty mempool and mirror under the
/// test deployment, no verifier to read funding from and nothing to be paid
/// by. A test that needs either sets the gate.
pub fn test_app_state() -> AppState {
    AppState {
        mempool: Mempool::new(CHAIN_ID, CORE),
        state_mirror: StateMirror::genesis(),
        batch_count: std::sync::Arc::new(tokio::sync::RwLock::new(0)),
        failures: FailureLog::default(),
        funding: None,
        payments: None,
        identity: TEST_IDENTITY,
    }
}

/// The router's answer to `req`: its status and its body, read as JSON.
pub async fn answer(app: &axum::Router, req: Request<Body>) -> (StatusCode, serde_json::Value) {
    let response = app.clone().oneshot(req).await.unwrap();
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

/// A POST of `body` as JSON.
pub fn json_post(uri: &str, body: &serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(body).unwrap()))
        .unwrap()
}

/// A GET of `uri`.
pub fn get(uri: &str) -> Request<Body> {
    Request::builder().uri(uri).body(Body::empty()).unwrap()
}

/// `op` as a party submits it, with nothing beside it.
pub fn submit_request(op: &KernelOp) -> Request<Body> {
    json_post("/submit", &serde_json::json!({ "operation": op }))
}

/// The door's answer to `op`.
pub async fn submit(app: &axum::Router, op: &KernelOp) -> (StatusCode, serde_json::Value) {
    answer(app, submit_request(op)).await
}
use figaro_sequencer::payment::{
    OrderPayment, PaymentGate, DEFAULT_BASE_FEE_HEADROOM_PCT, DEFAULT_LANDING_SECS,
    DELEGATION_MANAGER, NATIVE_BALANCE_CHANGE_ENFORCER,
};

/// What a test relay is paid by, on the chain at `rpc_url`.
pub fn test_gate(rpc_url: String) -> PaymentGate {
    PaymentGate {
        rpc_url,
        operator: Address::repeat_byte(0x0f),
        dao: Address::repeat_byte(0xda),
        founder: Address::repeat_byte(0xf0),
        key_registry: Address::repeat_byte(0x6e),
        delegation_manager: DELEGATION_MANAGER,
        balance_enforcer: NATIVE_BALANCE_CHANGE_ENFORCER,
        base_fee_headroom_pct: DEFAULT_BASE_FEE_HEADROOM_PCT,
        landing_secs: DEFAULT_LANDING_SECS,
    }
}

/// What a commit's sender hands the relay beside it when it pays by
/// `delegation`, or by none, and names no process design.
pub fn paid_by(delegation: impl Into<Option<Bytes>>) -> Option<OrderPayment> {
    Some(OrderPayment {
        provenance: None,
        delegation: delegation.into(),
    })
}

/// The funding gate of a test relay, reading `verifier` on the chain at
/// `rpc_url`.
pub fn test_funding_gate(rpc_url: String, verifier: Address) -> FundingGate {
    FundingGate {
        rpc_url,
        verifier,
        chain_id: CHAIN_ID,
    }
}

/// `op` as the mempool holds it under `id`: its key is `id`'s low byte, it
/// was never deferred, and nothing was handed beside it.
pub fn pending(id: u64, op: KernelOp) -> PendingOp {
    PendingOp {
        id,
        key: B256::with_last_byte(id as u8),
        op,
        deferred_since: None,
        behind: Vec::new(),
        payment: None,
    }
}

/// Multicall3, which calls for whoever asks: the relay never lands a
/// payment through it.
pub const MULTICALL3: Address = address!("cA11bde05977b3631167028862bE2a173976CA11");

pub use figaro_sequencer::mempool::ids_of;

/// The ids of the operations in `dropped`, each listed with the reason it was
/// dropped for, in their order.
pub fn dropped_ids(dropped: &[(PendingOp, String)]) -> Vec<u64> {
    dropped.iter().map(|(p, _)| p.id).collect()
}

/// The commitment `op` commits.
pub fn commitment_of(op: &KernelOp) -> &Commitment {
    match op {
        KernelOp::Commit { commitment, .. } => commitment,
        other => panic!("a commit, got {other:?}"),
    }
}

/// A commit of `commitment` nobody signed: for code that never reads the
/// signatures.
pub fn unsigned_commit(commitment: Commitment) -> KernelOp {
    KernelOp::Commit {
        commitment,
        buyer_sig: zero_signature(),
        seller_sig: zero_signature(),
    }
}

/// A resolve of `process_id` listing nothing, signed by no one: it never
/// applies, and anyone may submit one free.
pub fn never_applying_resolve(process_id: B256) -> KernelOp {
    KernelOp::Resolve {
        process_id,
        running_total: U256::ZERO,
        commitments: vec![],
        buyer_sig: zero_signature(),
    }
}

/// The canonical order with `change` made to it, signed by both parties.
pub fn signed_canonical_commit(change: impl FnOnce(&mut Commitment)) -> KernelOp {
    let mut commitment = figaro_prove_test::canonical_commitment();
    change(&mut commitment);
    figaro_prove_test::signed_commit_of(&commitment)
}

/// The order after `previous_total` on `template`'s process: `payment` carried
/// onto the running total, its salt `salt_offset` past the template's, every
/// other field the template's.
pub fn extending(
    template: &Commitment,
    previous_total: U256,
    payment: U256,
    salt_offset: u64,
) -> Commitment {
    Commitment {
        payment,
        running_total: previous_total + payment,
        salt: template.salt + U256::from(salt_offset),
        ..template.clone()
    }
}

/// A resolve of `process_id` at `running_total`, listing `commitments`, with
/// `buyer_sig` as handed: whether it covers them is the caller's case.
pub fn resolve_of(
    process_id: B256,
    running_total: U256,
    commitments: Vec<Commitment>,
    buyer_sig: Signature,
) -> KernelOp {
    KernelOp::Resolve {
        process_id,
        running_total,
        commitments,
        buyer_sig,
    }
}

/// `root` as an order on its own process: its process id the one `root`
/// opens, every other field `root`'s.
pub fn on_process(root: &Commitment) -> Commitment {
    Commitment {
        process_id: figaro_kernel::kernel::derive_commitment_ids(&domain(), root).1,
        ..root.clone()
    }
}

/// The canonical root commitment, and a second order on the same process
/// (same buyer, same seller, the running total carried forward), with the
/// buyer's resolve signature over the process holding both: the two commits,
/// the two commitments, the process id and that signature.
pub fn two_order_process() -> (KernelOp, KernelOp, Commitment, Commitment, B256, Signature) {
    let root = figaro_prove_test::canonical_commitment();
    let sub = extending(&on_process(&root), root.payment, U256::from(7u64), 1);
    let process_id = sub.process_id;
    let buyer_sig = sign_resolve(
        &process_id,
        &sub.running_total,
        &domain(),
        &make_signing_key(BUYER_KEY),
    );
    (
        figaro_prove_test::canonical_commit(),
        figaro_prove_test::signed_commit_of(&sub),
        root,
        sub,
        process_id,
        buyer_sig,
    )
}

/// A path under the system's temporary directory that no other run and no
/// other test uses: `figaro-<tag>-<process id>-<nanoseconds>`.
pub fn temp_path(tag: &str) -> std::path::PathBuf {
    let unique = figaro_sequencer::prover::unique_suffix().replace('.', "-");
    std::env::temp_dir().join(format!("figaro-{tag}-{unique}"))
}

/// A buffer a test's tracing subscriber writes every log line into.
#[derive(Clone, Default)]
pub struct LogSink(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl LogSink {
    /// Every line written so far.
    pub fn text(&self) -> String {
        String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
    }
}

impl std::io::Write for LogSink {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogSink {
    type Writer = LogSink;
    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

/// What this thread logs from here on, while the guard is held.
///
/// A second dispatcher, which takes nothing, is kept for the whole run: while
/// only one lives, `tracing` settles a log line's interest by the thread that
/// reaches it first, and a test on another thread would silence it here.
pub fn logged() -> (LogSink, tracing::subscriber::DefaultGuard) {
    static SECOND: std::sync::OnceLock<tracing::Dispatch> = std::sync::OnceLock::new();
    SECOND.get_or_init(|| tracing::Dispatch::new(tracing::subscriber::NoSubscriber::default()));
    let sink = LogSink::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(sink.clone())
        .with_max_level(tracing::Level::TRACE)
        .with_ansi(false)
        .finish();
    let guard = tracing::subscriber::set_default(subscriber);
    (sink, guard)
}
