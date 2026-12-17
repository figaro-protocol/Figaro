//! One tick of the relay's batch loop: drain the mempool, form a batch
//! against the chain's clock and the verifier's root, prove it, and send it.
//! `main` runs `tick` on its timer; a test runs it against a chain double.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use alloy_primitives::{Address, B256};
use tokio::sync::RwLock;
use tracing::{error, info, warn};

use figaro_kernel::kernel::apply_batch_with_state;
use figaro_kernel::state::KernelState;
use figaro_kernel::types::BatchInput;

use crate::api::{self, FailureLog};
use crate::assembler::{self, AssemblerConfig};
use crate::gas;
use crate::mempool::{Mempool, PendingOp};
use crate::prover::{self, ProveResult};
use crate::state::{self, Held, NextState, StateMirror, StateStore};
use crate::submitter::{self, FundingGate, SubmitterConfig};

/// What proves a formed batch. The relay's is `sp1_prove`.
pub type Prove =
    for<'a> fn(
        &'a BatchInput,
    ) -> Pin<Box<dyn Future<Output = Result<ProveResult, String>> + Send + 'a>>;

/// The relay's prover: `prover::prove_batch`, under the backend `SP1_PROVER` selects.
pub fn sp1_prove(
    batch: &BatchInput,
) -> Pin<Box<dyn Future<Output = Result<ProveResult, String>> + Send + '_>> {
    Box::pin(prover::prove_batch(batch))
}

/// What one tick works on: the relay's queues, its state, its configuration
/// and its prover.
pub struct Relay {
    pub mempool: Mempool,
    pub state_mirror: StateMirror,
    pub state_store: StateStore,
    pub batch_count: Arc<RwLock<u64>>,
    pub failures: FailureLog,
    pub config: AssemblerConfig,
    pub submitter_config: SubmitterConfig,
    pub funding: Option<FundingGate>,
    pub chain_id: u64,
    pub verifying_contract: Address,
    pub prove: Prove,
}

/// What a tick leaves to the next one.
pub struct TickMemory {
    /// The verifier root this relay last found it holds no state for.
    out_of_step: Option<B256>,
    /// The claims were cut to what the operations left last tick: this tick
    /// the operations plan on half the budget, so the claims get their turn.
    claims_starved: bool,
    /// The cap against the block's limit, when startup could not read it.
    cap_checked: bool,
    /// Refusals caused by a revoked approval, counted per address for the
    /// adversarial signal (exclusion itself needs no state — funding is
    /// re-read from the chain at every batch formation).
    revocations: submitter::RevocationLog,
}

impl TickMemory {
    pub fn new(config: &AssemblerConfig) -> Self {
        Self {
            out_of_step: None,
            claims_starved: false,
            cap_checked: config.settle_gas_cap_checked,
            revocations: submitter::RevocationLog::new(submitter::REVOCATION_SIGNAL_WINDOW),
        }
    }
}

/// One tick of the batch loop. `Err` is a reason the relay must stop: its
/// `SETTLE_GAS_CAP` is not below the chain's block gas limit, read on the
/// first tick that could read it.
pub async fn tick(relay: &Relay, memory: &mut TickMemory) -> Result<(), String> {
    let Relay {
        mempool,
        state_mirror,
        state_store,
        batch_count,
        failures,
        config,
        submitter_config,
        funding,
        chain_id,
        verifying_contract,
        prove,
    } = relay;
    let (chain_id, verifying_contract) = (*chain_id, *verifying_contract);
    let TickMemory {
        out_of_step,
        claims_starved,
        cap_checked,
        revocations,
    } = memory;
    let dry_run = submitter_config.verifier_address == Address::ZERO;

    // A deferred operation whose window has passed since its own first
    // deferral is dead-lettered at every tick, retried or not, and
    // whether or not this tick builds a batch, with what was filtered
    // behind it; what is left of its group is grouped again.
    let now = std::time::Instant::now();
    let expired = mempool.expire_deferred(now).await;
    api::record_dropped(failures, &expired, "the deferral").await;

    // Build only on the state behind the verifier's root. Asked before
    // anything is drained: a batch this relay sent may have landed
    // unread (its state is held, and becomes the mirror's here), or
    // another submitter's batch may have landed (its state is not held,
    // and no batch is built until it is). A root that cannot be read
    // leaves the tick's submissions queued.
    if !dry_run {
        match submitter::read_state_root(
            &submitter_config.rpc_url,
            submitter_config.verifier_address,
        )
        .await
        {
            Ok(root) => {
                if !step_to(root, state_mirror, state_store, batch_count).await {
                    if *out_of_step != Some(root) {
                        *out_of_step = Some(root);
                        let why = format!(
                            "the verifier's root {root:?} is not a state this relay holds — no batch is built until it is"
                        );
                        error!("{why}");
                        failures.record(&[], why).await;
                    }
                    return Ok(());
                }
                *out_of_step = None;
            }
            Err(e) => {
                warn!(%e, "Could not read the verifier's root — no batch this tick");
                return Ok(());
            }
        }
    }

    // The batch's clock is the chain's: the guest checks every
    // commitment deadline against it, and the verifier refuses one ahead
    // of its own block. Read before anything is drained: a clock that
    // cannot be read leaves the tick's submissions queued.
    let timestamp = match submitter::read_chain_timestamp(&submitter_config.rpc_url).await {
        Ok(t) => t,
        Err(e) => {
            warn!(%e, "Could not read the chain's clock — no batch this tick");
            return Ok(());
        }
    };

    // Drain pending operations AND the usage claims together.
    //
    // Claims are proved against the batch's POST-state, so a claim for an
    // order this same batch resolves is credited by this same batch. But a
    // claim ALONE is also a valid batch: its uses ride the public values,
    // so a batch that moves no state still carries them to the counter.
    // Draining before the empty-check (and admitting a claims-only batch
    // below) is what stops a claim submitted after the last trade from
    // sitting in the mempool forever.
    // At most MAX_BATCH_OPS operations: a batch has to fit in one block
    // and be proved in one sitting. The rest wait for the next tick. The
    // queue is drained first; deferred operations ride only in the room
    // it leaves empty.
    let pending = mempool.drain_up_to(config.max_ops).await;
    let usage_claims = mempool.drain_usage().await;

    // Pre-filter usage claims against live chain state so a claim the
    // counter would not count (a process not attributed, a process design
    // or a seller not live or not seasoned at the chain's clock, a process
    // counted in an earlier period, a seller of a process already counted)
    // never enters a proof. The counter's own gates remain the on-chain
    // backstop for the residual race (a seller unstaking after this read).
    let (usage_claims, dropped_claims) =
        submitter::filter_usage_claims(submitter_config, usage_claims, timestamp).await;
    api::record_dropped_claims(
        failures,
        &dropped_claims,
        "the usage-claim pre-filter — the counter would reject it",
    )
    .await;

    if pending.is_empty() && usage_claims.is_empty() {
        return Ok(());
    }

    // Get current state snapshot
    let prev_state = state_mirror.snapshot().await;

    // Stateful filter: trial-apply each op against the state mirror
    // and drop any that would abort the proof. A batch's run is
    // all-or-nothing, so one poison op must never reach the prover.
    let (valid, poison) = assembler::filter_applicable_ops(
        chain_id,
        verifying_contract,
        timestamp,
        &prev_state,
        pending,
    );
    // An op that applies against no order of THIS drain — its dependency
    // may sit past the drain's cut, be carried by a batch in flight, not
    // be submitted yet, or never come — is deferred, not dead-lettered:
    // it waits apart from the queue, drained again only into the room
    // the queue leaves, until its window from first deferral passes
    // (`mempool.rs`, `defer`; `formal/RelayState.tla`, `DeferSpec`).
    // One the Core refuses for good against the landed state alone —
    // a process or order that already exists or resolved, a deadline
    // past, a signature or a witness that fails — is dead-lettered at
    // once with the Core's reason (`assembler::is_permanent_refusal`).
    // What names a process or an order only a refused commit would have
    // created goes with it, at once.
    let (poison, refused, built_on_refused) = assembler::split_permanent_refusals(
        chain_id,
        verifying_contract,
        timestamp,
        &prev_state,
        poison,
    );
    api::record_dropped(failures, &refused, "batch formation").await;
    api::record_dropped(failures, &built_on_refused, "batch formation").await;
    let poison_count = poison.len();
    let mut to_defer: Vec<PendingOp> = Vec::with_capacity(poison.len());
    for (p, reason) in poison {
        info!(id = p.id, %reason, "Deferred at batch formation — applies against no order of this drain");
        to_defer.push(p);
    }

    // Funding at batch formation, against the latest block: a commit
    // whose bonds fail to pull would revert the whole batch. A verified
    // shortfall is dead-lettered and re-submittable, never proved; a
    // commit whose funding could not be read is deferred, and read again
    // when it is next drained.
    let (valid, unfunded) = submitter::filter_funded_commits(funding.as_ref(), valid).await;
    let (unread, unfunded): (Vec<_>, Vec<_>) = unfunded
        .into_iter()
        .partition(|(_, why, _)| submitter::is_unverifiable_drop(why));
    for (p, reason, _) in &unfunded {
        warn!(id = p.id, %reason, "Dropped commit at batch formation");
        failures.record(&[p.id], reason.clone()).await;
    }
    let unread: Vec<PendingOp> = unread
        .into_iter()
        .map(|(p, reason, _)| {
            info!(id = p.id, %reason, "Deferred at batch formation — funding could not be read");
            p
        })
        .collect();
    // A wallet-code operation whose party's code does not validate it, as
    // the verifier will ask, reverts the whole batch on chain, a resolve
    // and an attestation alike: dropped here, alone.
    let (mut valid, unvalidated) = submitter::filter_wallet_code_ops(funding.as_ref(), valid).await;
    for (p, reason) in &unvalidated {
        warn!(id = p.id, %reason, "Dropped wallet-code operation at batch formation");
        failures.record(&[p.id], reason.clone()).await;
    }
    // What was filtered into an order behind a dropped commit or
    // attestation is filtered again without it, as after a capacity
    // drop: left in the batch, it would fail the Core's rules at planning and
    // cost the whole tick's batch. What applies once the deferred commits
    // are restored moves with them; the rest is dead-lettered.
    if !unfunded.is_empty() || !unvalidated.is_empty() || !unread.is_empty() {
        // Each that follows a deferred operation rides behind what it was
        // filtered behind, and is dead-lettered with it.
        let crate::mempool::Refiltered {
            kept: again,
            follow,
            dropped: built_on_them,
            ..
        } = mempool.refilter_behind_deferred(
            timestamp,
            &prev_state,
            std::mem::take(&mut valid),
            &unread,
        );
        for (p, reason) in &built_on_them {
            let why = format!("built on an operation dropped at batch formation: {reason}");
            error!(id = p.id, %why, "Dead-lettered");
            failures.record(&[p.id], why).await;
        }
        for p in &follow {
            info!(
                id = p.id,
                "Deferred at batch formation with the commit it was filtered behind"
            );
        }
        to_defer.extend(unread);
        to_defer.extend(follow);
        valid = again;
    }
    // Grouped by the processes they touch, transitively: the groups
    // decide what is drained again together. One deferred past its
    // window since its own first deferral is dead-lettered instead, with
    // what was filtered behind it.
    let expired = mempool.defer(to_defer, now).await;
    api::record_dropped(failures, &expired, "batch formation").await;
    if valid.is_empty() && usage_claims.is_empty() {
        return Ok(());
    }
    // Falling through with `valid` empty and claims present is deliberate:
    // the claims prove against state that already resolved, so they are
    // independent of whatever poisoned the ops.

    let op_count = valid.len();
    info!(
        ops = op_count,
        usage_claims = usage_claims.len(),
        deferred = poison_count,
        "Assembling batch"
    );

    // The period is a CHAIN fact — asked of the counter, never derived
    // from the sequencer's clock. If there is no counter, or accrual has
    // closed, the batch resolves crediting nothing, and the claims are
    // dropped. A read the node never answered says nothing of the period:
    // the claims wait for the next tick, and this batch credits nothing.
    let mut usage = match submitter::read_usage_context(
        &submitter_config.rpc_url,
        submitter_config.usage_counter_address,
    )
    .await
    {
        Ok(submitter::UsagePeriod::Open(period)) => assembler::UsageContext {
            claims: usage_claims,
            period,
        },
        Ok(answer) => {
            if !usage_claims.is_empty() {
                let why = match answer {
                    submitter::UsagePeriod::NoCounter => "no usage counter is configured",
                    _ => "accrual has closed: the counter refuses currentPeriod()",
                };
                warn!(claims = usage_claims.len(), "Dropping usage claims — {why}");
                failures
                    .record_claims(usage_claims.len() as u64, why.to_string())
                    .await;
            }
            assembler::UsageContext::default()
        }
        Err(e) => {
            if !usage_claims.is_empty() {
                warn!(%e, claims = usage_claims.len(), "Usage claims wait for the next tick — the counter's period could not be read");
                mempool.requeue_usage(usage_claims).await;
            }
            assembler::UsageContext::default()
        }
    };

    // The batch's landing has to fit one block, under the chain's cap on
    // one transaction: what it costs the chain is what it publishes
    // (`gas.rs`), planned from the batch's own execution — the
    // positions, events and uses it would publish, the
    // calldata it would carry — against the budget. The limit is the
    // latest block's, read every tick; a tick on which it cannot be read
    // plans under the cap alone. MAX_BATCH_OPS stays the operator's bound
    // on what the prover finishes in one sitting; this is the chain's.
    let budget = match submitter::read_block_gas_limit(&submitter_config.rpc_url).await {
        Ok(block_gas_limit) => {
            if !*cap_checked {
                if config.settle_gas_cap > gas::settle_gas_budget(block_gas_limit, u64::MAX) {
                    error!(
                        cap = config.settle_gas_cap,
                        %block_gas_limit,
                        "refusing to run: SETTLE_GAS_CAP is not below 95 percent of the chain's block gas limit"
                    );
                    return Err(
                        "SETTLE_GAS_CAP is not below 95 percent of the chain's block gas limit"
                            .to_string(),
                    );
                }
                *cap_checked = true;
            }
            gas::settle_gas_budget(block_gas_limit, config.settle_gas_cap)
        }
        Err(e) => {
            warn!(%e, cap = config.settle_gas_cap, "Could not read the block gas limit; this tick plans under the transaction cap alone");
            gas::settle_gas_budget(u64::MAX, config.settle_gas_cap)
        }
    };
    let proof_len = prover::proof_calldata_len();
    let mut estimate = |input: &BatchInput| {
        let (pv, positions, events, _) =
            apply_batch_with_state(input).map_err(|e| format!("kernel execution failed: {e}"))?;
        let stream = figaro_kernel::operation_stream::encode_operation_stream(
            &input.operations,
            &input.usage_claims,
        );
        // The plan `submit_batch` holds the proved batch to, read the
        // same way.
        submitter::settle_plan(&positions, &events, &pv.abi_encode(), proof_len, &stream)
    };

    // A commit that would grow a batch-path process past what one landing
    // can resolve under the chain's cap is dropped here: such a process
    // has no resolve any relay on the chain can land, and its bonds
    // would stay where they are. The bound is the cap's, stable across
    // ticks — a process outlives the tick it was admitted on — never the
    // tick's budget. Dead-lettered, re-submittable once the process has
    // resolved. What was filtered into an order behind a dropped commit
    // is filtered again without it.
    let cap_budget = gas::settle_gas_budget(u64::MAX, config.settle_gas_cap);
    let max_orders = gas::max_orders_in_one_settle(cap_budget);
    let (mut valid, outgrown) = assembler::filter_commits_within_resolve_capacity(
        chain_id,
        verifying_contract,
        &prev_state,
        valid,
        max_orders,
    );
    for (p, reason) in &outgrown {
        warn!(id = p.id, %reason, "Dropped commit at batch formation");
        failures.record(&[p.id], reason.clone()).await;
    }
    if !outgrown.is_empty() {
        let (again, built_on_them) = assembler::filter_applicable_ops(
            chain_id,
            verifying_contract,
            timestamp,
            &prev_state,
            std::mem::take(&mut valid),
        );
        for (p, reason) in &built_on_them {
            let why = format!("built on a commit that would grow its process past what one settle can resolve: {reason}");
            error!(id = p.id, %why, "Dead-lettered");
            failures.record(&[p.id], why).await;
        }
        valid = again;
    }

    // The claims against every operation drained: a claim that credits
    // no order the batch resolves, in any order, is poison and is dropped
    // (the guest would abort the whole proof on it). A second claim of a
    // (process, seller) the batch already carries would not abort it —
    // the guest gives it no use of its own — and is dropped too, so the
    // batch carries no stream bytes for nothing. A claim stranded by the
    // cut below is another matter, and waits.
    let all_ops: Vec<_> = valid.iter().map(|p| p.op.clone()).collect();
    if !usage.claims.is_empty() {
        let (kept, dropped) = assembler::filter_applicable_claims(
            chain_id,
            verifying_contract,
            timestamp,
            &prev_state,
            &all_ops,
            std::mem::take(&mut usage.claims),
        );
        api::record_dropped_claims(failures, &dropped, "batch formation — it would abort the batch proof, or repeats a use the batch already carries").await;
        usage.claims = kept;
    }
    if valid.is_empty() && usage.claims.is_empty() {
        return Ok(());
    }

    // First the operations: the longest prefix of the execution order
    // whose landing fits this tick's budget. An operation that fits no
    // landing under the chain's cap on its own is dead-lettered with the
    // gas it was planned at, and the rest are filtered again without it —
    // the order they were filtered into may have built on it — before
    // the plan goes on; one that fits the cap but not this tick's budget
    // waits. The operations after the kept prefix go back to the front
    // of the mempool untried.
    let ops_budget = if *claims_starved && !usage.claims.is_empty() {
        budget / 2
    } else {
        budget
    };
    let batch = loop {
        let ops: Vec<_> = valid.iter().map(|p| p.op.clone()).collect();
        let batch = assembler::assemble_batch(
            chain_id,
            verifying_contract,
            timestamp,
            ops,
            prev_state.clone(),
            usage.clone(),
        );
        let planned = match gas::trim_ops_to_budget(
            batch,
            cap_budget,
            budget,
            ops_budget,
            &mut estimate,
        ) {
            Ok(planned) => planned,
            // Only the first operation alone fails here: a longer prefix
            // that fails to plan is cut, its rest given back
            // (`gas::trim_ops_to_budget`). The first passed the mirror's
            // trial on its own, so this is no operation's fault.
            Err(e) => {
                let n = valid.len();
                error!(%e, ops = n, "Batch failed to execute while being planned — dead-lettered");
                failures
                    .record(&ids_of(&valid), format!("planning failed: {e}"))
                    .await;
                valid.clear();
                break None;
            }
        };
        if let Some((_, planned_gas)) = planned.unfit {
            let unfit = valid.remove(0);
            let why = format!(
                "fits no settle under this relay's SETTLE_GAS_CAP on its own (this relay's own limit, not one the chain enforces): planned at {planned_gas} gas against the cap's {cap_budget}; a resolve this large means the process outgrew what one settle of this relay carries"
            );
            error!(id = unfit.id, %why, "Dead-lettered");
            failures.record(&[unfit.id], why).await;
            let (again, built_on_it) = assembler::filter_applicable_ops(
                chain_id,
                verifying_contract,
                timestamp,
                &prev_state,
                std::mem::take(&mut valid),
            );
            for (p, reason) in &built_on_it {
                let why = format!("built on an operation that fits no batch: {reason}");
                error!(id = p.id, %why, "Dead-lettered");
                failures.record(&[p.id], why).await;
            }
            valid = again;
            if valid.is_empty() {
                break None;
            }
            continue;
        }
        let returned = valid.split_off(valid.len() - planned.given_back.len());
        if !returned.is_empty() {
            info!(
                kept = planned.batch.operations.len(),
                given_back = returned.len(),
                %budget,
                "Batch cut to the block's gas budget; the operations after the kept prefix wait for the next tick"
            );
            mempool.give_back(returned).await;
        }
        break Some(planned.batch);
    };
    let Some(mut batch) = batch else {
        // No operation is left to prove. The claims were admitted against
        // operations that are gone: they wait for the next tick.
        if !usage.claims.is_empty() {
            mempool
                .requeue_usage(std::mem::take(&mut usage.claims))
                .await;
        }
        return Ok(());
    };

    // Then the claims, filtered again against the operations kept — a
    // claim credits an order the batch resolves — the stranded ones set
    // aside for the tick their order lands in, and cut to the budget the
    // same way; the claims cut wait too, and take the next tick's turn.
    if batch.operations.len() != all_ops.len() && !batch.usage_claims.is_empty() {
        let (kept_claims, stranded) = assembler::filter_applicable_claims(
            chain_id,
            verifying_contract,
            timestamp,
            &batch.prev_state,
            &batch.operations,
            std::mem::take(&mut batch.usage_claims),
        );
        if !stranded.is_empty() {
            info!(claims = stranded.len(), "Usage claims set aside with the operations they credit; they wait for the next tick");
            mempool
                .requeue_usage(stranded.into_iter().map(|(claim, _)| claim).collect())
                .await;
        }
        batch.usage_claims = kept_claims;
    }
    let claims_planned = batch.usage_claims.len() as u64;
    let (batch, claims_given_back) = match gas::trim_claims_to_budget(batch, budget, &mut estimate)
    {
        Ok(cut) => cut,
        Err(e) => {
            let n = valid.len();
            error!(%e, ops = n, "Batch failed to execute while its claims were planned — dead-lettered");
            failures
                .record(&ids_of(&valid), format!("planning failed: {e}"))
                .await;
            failures
                .record_claims(claims_planned, format!("planning failed: {e}"))
                .await;
            return Ok(());
        }
    };
    *claims_starved = !claims_given_back.is_empty();
    if *claims_starved {
        info!(claims = claims_given_back.len(), %budget, "Usage claims cut to the block's gas budget; the rest wait for the next tick, and take its first half");
        mempool.requeue_usage(claims_given_back).await;
    }
    if batch.operations.is_empty() && batch.usage_claims.is_empty() {
        return Ok(());
    }
    let op_count = batch.operations.len();

    // Prove
    let result = match prove(&batch).await {
        Ok(r) => r,
        Err(e) => {
            // The batch passed the op-by-op filter but still failed
            // to prove as a whole — a filter/mirror divergence, not a
            // normal poison op. Re-queuing would loop forever, so
            // dead-letter the batch instead.
            error!(%e, ops = op_count, "Batch failed to prove after filtering — dead-lettered");
            failures
                .record(&ids_of(&valid), format!("prove failed: {e}"))
                .await;
            failures
                .record_claims(
                    batch.usage_claims.len() as u64,
                    format!("prove failed: {e}"),
                )
                .await;
            return Ok(());
        }
    };

    // The state this batch produces is on disk BEFORE the batch is
    // sent: once the transaction is out, the verifier's root can move to
    // it whether or not this relay reads the receipt, or lives to. A
    // batch that leaves the root where it is (attestations alone change
    // no state) produces no new state to hold.
    let next_root = result.public_values.new_state_root;
    let moves_root = next_root != result.public_values.prev_state_root;
    let next = NextState {
        root: next_root,
        state: result.post_state.to_snapshot(),
        prev_root: result.public_values.prev_state_root,
    };
    if moves_root {
        if let Err(e) = state_store.hold_next(next.clone()).await {
            error!(%e, "Could not write the batch's state — the batch is not sent; re-queuing operations");
            requeue_or_dead_letter(mempool, failures, valid).await;
            failures
                .record_claims(
                    batch.usage_claims.len() as u64,
                    format!("the batch's state could not be written: {e}"),
                )
                .await;
            return Ok(());
        }
    }

    // Submit on-chain (advance state mirror only on success)
    if !dry_run {
        // The batch is held to its own plan, never the tick's whole
        // budget: `submit_batch` derives its ceiling from what it sends.
        let outcome = submitter::submit_batch(submitter_config, &result, budget).await;
        // The chain's root decides, not this transaction's fate alone:
        // the same batch sent on an earlier tick, its receipt unread,
        // may be what moved the root here. Asked only of a batch that
        // moves the root — one that does not leaves nothing to read.
        let landed_earlier = moves_root
            && outcome.is_err()
            && submitter::read_state_root(
                &submitter_config.rpc_url,
                submitter_config.verifier_address,
            )
            .await
            .is_ok_and(|root| root == next_root);
        if landed_earlier {
            step_to(next_root, state_mirror, state_store, batch_count).await;
            info!(new_root = ?next_root, ops = op_count, "Batch already resolved on-chain by an earlier send, state mirror advanced");
            return Ok(());
        }
        match outcome {
            Ok(tx_hash) => {
                adopt(next, state_mirror, state_store, batch_count).await;
                info!(
                    ?tx_hash,
                    new_root = ?next_root,
                    ops = op_count,
                    "Batch resolved on-chain, state mirror advanced"
                );
            }
            Err(e) if e.deterministic => {
                // The batch's state stays held: its proof is public now,
                // and anyone can send it again while the verifier's root
                // is its previous root (a revoker who re-approves
                // revives it).
                //
                // The chain EVALUATED the resolve and refused. One cause
                // is adversarial and recoverable: a party who revoked
                // its approval after the funding check reverts the whole
                // pull at no cost to itself. Funding is re-read at the
                // latest block to name it — the revoker's operations
                // alone are dead-lettered (re-submittable once funded),
                // everyone else's re-queue, and the next tick builds a
                // fresh batch without the revoker; the refused batch
                // itself is never re-sent. Repeated revocation from one
                // address within the window is the adversarial signal.
                // The batch's own order: what the refusal leaves to
                // retry keeps it, so no operation is tried before one
                // it was built on.
                let order: Vec<B256> = valid.iter().map(|p| p.key).collect();
                let (mut still_funded, unfunded) =
                    submitter::filter_funded_commits(funding.as_ref(), valid).await;
                // Only a VERIFIED shortfall names a revoker; a wallet
                // whose read failed is re-queued below
                // and must not be logged as one.
                let (revoked, unverifiable): (Vec<_>, Vec<_>) = unfunded
                    .into_iter()
                    .partition(|(_, why, _)| !submitter::is_unverifiable_drop(why));
                // The other cause a party controls at no cost to anyone
                // else's bond: a wallet-code operation whose party's code
                // answered yes at formation and no at resolution, or
                // burned the gas forwarded to it. Its code is
                // asked again; only a verdict names it, a read failure
                // re-queues with the rest.
                let (kept, code_dropped) = submitter::filter_wallet_code_ops(
                    funding.as_ref(),
                    std::mem::take(&mut still_funded),
                )
                .await;
                still_funded = kept;
                let (code_unread, code_refused): (Vec<_>, Vec<_>) = code_dropped
                    .into_iter()
                    .partition(|(_, why)| why.starts_with(submitter::WALLET_CODE_UNREAD));
                still_funded.extend(code_unread.into_iter().map(|(op, _)| op));
                // A named party's operations are dead-lettered and the
                // rest re-queued; nobody named, a batch carrying a
                // wallet-code operation dead-letters those operations
                // alone (its party's code may answer an eth_call otherwise
                // than the transaction, or burn the forwarded gas, for
                // free); a batch with neither is isolated by splitting
                // (`classify_deterministic_revert`, `Mempool::isolate`).
                let named_revoker = !revoked.is_empty();
                let verdict = submitter::classify_deterministic_revert(
                    &order,
                    still_funded,
                    revoked,
                    unverifiable.into_iter().map(|(op, _, _)| op).collect(),
                    code_refused,
                );
                let claims_reason = verdict.claims_reason(named_revoker, &e.message);
                if !verdict.named() {
                    // Nobody named: some other deterministic cause, or
                    // the re-read could not see one (a revoker who
                    // re-approved before the re-read lands here — the
                    // residual the handover's limitation 3 states).
                    // Within the split budget no operation is
                    // dead-lettered for a revert it may not have caused:
                    // the batch's operations wait apart, in halves of
                    // its order, each tried alone in a batch of its own,
                    // so the one that reverts alone is dead-lettered
                    // alone and every other lands, unless its deadline or
                    // deferral window passes while the queue waits. The
                    // refused batch itself is never re-sent. Past the
                    // budget the rest of a set refused again is
                    // dead-lettered unattributed, with the reason, on
                    // /status. A batch of claims alone isolates nothing.
                    if !verdict.isolate.is_empty() {
                        warn!(error = %e, ops = verdict.isolate.len(), "Deterministic resolve revert naming nobody — isolating the operations by splitting, NOT re-sending the batch");
                        for (op, why) in mempool.isolate(verdict.isolate).await {
                            error!(id = op.id, %why, "Dead-lettered by the isolation");
                            failures.record(&[op.id], why).await;
                        }
                    }
                    failures
                        .record_claims(batch.usage_claims.len() as u64, claims_reason)
                        .await;
                } else {
                    let mut signaled: Vec<Address> = Vec::new();
                    for (op, why, who) in &verdict.dead {
                        error!(id = op.id, who = ?who, %why, "Named by the refused batch — dead-lettered, re-submittable");
                        failures.record(&[op.id], why.clone()).await;
                        if let Some(who) = who {
                            if !signaled.contains(who) {
                                signaled.push(*who);
                            }
                        }
                    }
                    failures
                        .record_claims(batch.usage_claims.len() as u64, claims_reason)
                        .await;
                    for who in signaled {
                        let hits = revocations.record(who);
                        if hits > 1 {
                            error!(%who, hits, window_secs = submitter::REVOCATION_SIGNAL_WINDOW.as_secs(), "ADVERSARIAL SIGNAL — repeated refusals from one address within the window");
                        }
                    }
                    // A wallet whose re-read failed re-queues with the
                    // rest: the next formation reads again and decides.
                    // Re-queued ops re-prove at most to the re-queue cap;
                    // the refused batch itself is never re-sent.
                    if !verdict.requeue.is_empty() {
                        info!(ops = verdict.requeue.len(), "Re-queuing the other operations — the next batch is built without what the refusal named");
                        requeue_or_dead_letter(mempool, failures, verdict.requeue).await;
                    }
                }
            }
            Err(e) => {
                // Transport trouble is transient — the ops are valid,
                // so re-queue them for the next tick. Past the re-queue
                // cap an op is dead-lettered instead, so a batch that
                // never lands is not re-proved forever.
                error!(error = %e, "On-chain submission failed (transient) — re-queuing operations");
                requeue_or_dead_letter(mempool, failures, valid).await;
                failures
                    .record_claims(
                        batch.usage_claims.len() as u64,
                        format!("on-chain submission failed (transient): {}", e.message),
                    )
                    .await;
            }
        }
    } else {
        adopt(next, state_mirror, state_store, batch_count).await;
        info!(
            new_root = ?next_root,
            ops = op_count,
            "Batch proved (no verifier configured — dry run), state mirror advanced"
        );
    }
    Ok(())
}

/// Re-queue ops whose batch was not evaluated by the chain; past the
/// re-queue cap an op is dead-lettered instead.
async fn requeue_or_dead_letter(mempool: &Mempool, failures: &FailureLog, ops: Vec<PendingOp>) {
    let dropped = mempool.requeue(ops).await;
    for (op, why) in dropped {
        error!(id = op.id, %why, "Dead-lettered after repeated transient failures");
        failures.record(&[op.id], why).await;
    }
}

/// The ids `/submit` answered for `ops`, in their order.
fn ids_of(ops: &[PendingOp]) -> Vec<u64> {
    ops.iter().map(|p| p.id).collect()
}

/// Bring the mirror to the held state whose root is `root`, the verifier's.
/// `false`: this relay holds no such state, and builds nothing on what it has.
///
/// A held next state arrives here when its batch landed without this relay
/// reading the receipt: its own transaction, or the same proof sent by
/// someone else.
pub async fn step_to(
    root: B256,
    state_mirror: &StateMirror,
    state_store: &StateStore,
    batch_count: &Arc<RwLock<u64>>,
) -> bool {
    match state::held_state_for(state_mirror, state_store, root).await {
        Some(Held::Current) => true,
        Some(Held::Next(next)) => {
            adopt(*next, state_mirror, state_store, batch_count).await;
            true
        }
        None => false,
    }
}

/// A batch landed (or, in a dry run, proved): its state becomes the mirror's
/// and the kept one, and the batch count moves by one. A kept file that cannot be written leaves the state held in
/// the journal, where the next start finds it.
pub async fn adopt(
    next: NextState,
    state_mirror: &StateMirror,
    state_store: &StateStore,
    batch_count: &Arc<RwLock<u64>>,
) {
    state_mirror
        .advance(KernelState::from_snapshot(&next.state))
        .await;
    if let Err(e) = state_store.keep(next.root, &next.state).await {
        error!(%e, root = ?next.root, "Could not write the kept state — it stays held in the next-state journal");
    }
    *batch_count.write().await += 1;
}
