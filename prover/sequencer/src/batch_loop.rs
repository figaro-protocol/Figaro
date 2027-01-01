//! One tick of the relay's batch loop: drain the mempool, form a batch
//! against the chain's clock and the verifier's root, prove it, and send it.
//! `main` runs `tick` on its timer; a test runs it against a chain double.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use alloy_primitives::{Address, B256};
use tokio::sync::RwLock;
use tracing::{error, info, warn};

use figaro_kernel::state::KernelState;
use figaro_kernel::types::{BatchInput, KernelStateSnapshot};

use crate::api::{self, FailureLog};
use crate::assembler::{self, AssemblerConfig};
use crate::gas;
use crate::mempool::{ids_of, Mempool, PendingOp};
use crate::payment::{self, PaymentGate};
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
    /// What the orders pay and to whom; `None` in the prove-only dry run, and
    /// on a relay whose operator configured no payment, which takes no commit.
    pub payments: Option<PaymentGate>,
    pub chain_id: u64,
    pub verifying_contract: Address,
    pub prove: Prove,
}

/// What a tick leaves to the next one.
pub struct TickMemory {
    /// The verifier root this relay last found it holds no state for.
    out_of_step: Option<B256>,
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
        payments,
        chain_id,
        verifying_contract,
        prove,
    } = relay;
    let (chain_id, verifying_contract) = (*chain_id, *verifying_contract);
    let TickMemory {
        out_of_step,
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

    // At most MAX_BATCH_OPS operations: a batch has to fit in one block
    // and be proved in one sitting. The rest wait for the next tick. The
    // queue is drained first; deferred operations ride only in the room
    // it leaves empty.
    let pending = mempool.drain_up_to(config.max_ops).await;

    if pending.is_empty() {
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
    //
    // A wallet-code operation whose party's code does not validate it, as
    // the verifier will ask, reverts the whole batch on chain, a resolve
    // and an attestation alike: dropped here, alone, and so is one whose
    // party's code could not be asked.
    //
    // Every order pays its fee and its share of the gas in the transaction
    // that lands it: a commit whose payment fails would revert the whole
    // batch, or be carried unpaid. Judged before anything is proved, as its
    // bonds are, and dead-lettered alone; one that could not be asked of the
    // chain is deferred.
    let Asked {
        kept: mut valid,
        unfunded,
        funding_unread,
        code_dropped,
        unpaid,
        payment_unread,
    } = ask_the_chain(funding.as_ref(), payments.as_ref(), valid).await;
    for (p, reason, _) in &unfunded {
        api::record_drop(failures, p, reason, "batch formation").await;
    }
    api::record_dropped(failures, &code_dropped, "batch formation").await;
    for (p, reason, _) in &unpaid {
        api::record_drop(failures, p, reason, "batch formation").await;
    }
    let mut unread: Vec<PendingOp> =
        Vec::with_capacity(funding_unread.len() + payment_unread.len());
    for (p, reason, _) in funding_unread {
        info!(id = p.id, %reason, "Deferred at batch formation — funding could not be read");
        unread.push(p);
    }
    for (p, reason) in payment_unread {
        info!(id = p.id, %reason, "Deferred at batch formation — its payment could not be asked");
        unread.push(p);
    }
    // What was filtered into an order behind a dropped commit or
    // attestation is filtered again without it, as after a capacity
    // drop: left in the batch, it would fail the Core's rules at planning and
    // cost the whole tick's batch. What applies once the deferred commits
    // are restored moves with them; the rest is dead-lettered.
    if !unfunded.is_empty() || !code_dropped.is_empty() || !unpaid.is_empty() || !unread.is_empty()
    {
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
        dead_letter_built_on(
            failures,
            &built_on_them,
            "built on an operation dropped at batch formation",
        )
        .await;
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
    if valid.is_empty() {
        return Ok(());
    }
    let op_count = valid.len();
    info!(ops = op_count, deferred = poison_count, "Assembling batch");

    // The batch's landing has to fit one block, under the chain's cap on
    // one transaction: what it costs the chain is what it publishes
    // (`gas.rs`), planned from the batch's own execution — the
    // positions and events it would publish, the
    // calldata it would carry — against the budget. The limit is the
    // latest block's, read every tick; a tick on which it cannot be read
    // plans under the cap alone. MAX_BATCH_OPS stays the operator's bound
    // on what the prover finishes in one sitting; this is the chain's.
    let budget = match submitter::read_block_gas_limit(&submitter_config.rpc_url).await {
        Ok(block_gas_limit) => {
            if !*cap_checked {
                if let Err(reason) = gas::refuse_settle_cap(config.settle_gas_cap, block_gas_limit)
                {
                    error!(
                        cap = config.settle_gas_cap,
                        %block_gas_limit,
                        "refusing to run: {reason}"
                    );
                    return Err(reason);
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
        let run = prover::execute(input)?;
        // The plan `submit_batch` holds the proved batch to, read the
        // same way.
        let settle = submitter::settle_plan(
            &run.positions,
            &run.events,
            &run.public_values_bytes,
            proof_len,
            &run.operations_bytes,
        )?;
        Ok(settle + submitter::planned_payments_gas(payments.as_ref(), &input.operations))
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
    api::record_dropped(failures, &outgrown, "batch formation").await;
    if !outgrown.is_empty() {
        valid = refilter_without_dropped(
            relay,
            timestamp,
            &prev_state,
            valid,
            "built on a commit that would grow its process past what one settle can resolve",
        )
        .await;
    }

    if valid.is_empty() {
        return Ok(());
    }

    // The longest prefix of the execution order
    // whose landing fits this tick's budget. An operation that fits no
    // landing under the chain's cap on its own is dead-lettered with the
    // gas it was planned at, and the rest are filtered again without it —
    // the order they were filtered into may have built on it — before
    // the plan goes on; one that fits the cap but not this tick's budget
    // waits. The operations after the kept prefix go back to the front
    // of the mempool untried.
    let batch = loop {
        let ops: Vec<_> = valid.iter().map(|p| p.op.clone()).collect();
        let batch = assembler::assemble_batch(
            chain_id,
            verifying_contract,
            timestamp,
            ops,
            prev_state.clone(),
        );
        let planned = match gas::trim_ops_to_budget(batch, cap_budget, budget, &mut estimate) {
            Ok(planned) => planned,
            // Only the first operation alone fails here: a longer prefix
            // that fails to plan is cut, its rest given back
            // (`gas::trim_ops_to_budget`). The first passed the mirror's
            // trial on its own, so this is no operation's fault.
            Err(e) => {
                dead_letter_batch(failures, &valid, "planning", &e).await;
                valid.clear();
                break None;
            }
        };
        if let Some((_, planned_gas)) = planned.unfit {
            let unfit = valid.remove(0);
            let why = format!(
                "fits no settle under this relay's SETTLE_GAS_CAP on its own (this relay's own limit, not one the chain enforces): planned at {planned_gas} gas against the cap's {cap_budget}; a resolve this large means the process outgrew what one settle of this relay carries"
            );
            dead_letter(failures, &unfit, why, "Dead-lettered").await;
            valid = refilter_without_dropped(
                relay,
                timestamp,
                &prev_state,
                valid,
                "built on an operation that fits no batch",
            )
            .await;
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
    // No operation is left to prove.
    let Some(batch) = batch else {
        return Ok(());
    };
    if batch.operations.is_empty() {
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
            dead_letter_batch(failures, &valid, "prove", &e).await;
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
            return Ok(());
        }
    }

    // Submit on-chain (advance state mirror only on success)
    if !dry_run {
        // The batch is held to its own plan, never the tick's whole
        // budget: `submit_batch` derives its ceiling from what it sends.
        let outcome = submitter::submit_batch(
            submitter_config,
            &result,
            budget,
            payments.as_ref().map(|gate| (gate, valid.as_slice())),
        )
        .await;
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
                let asked = ask_the_chain(funding.as_ref(), payments.as_ref(), valid).await;
                // Only a VERIFIED shortfall names a revoker; a wallet
                // whose read failed is re-queued below
                // and must not be logged as one. A payment withdrawn,
                // spent or expired since names its payer the same way: its
                // redemption reverts the batch as a missing bond does.
                let mut revoked = asked.unfunded;
                revoked.extend(asked.unpaid);
                let funding_unread = asked.funding_unread.into_iter().map(|(op, _, _)| op);
                let payment_unread = asked.payment_unread.into_iter().map(|(op, _)| op);
                let unverifiable: Vec<PendingOp> = funding_unread.chain(payment_unread).collect();
                // The other cause a party controls at no cost to anyone
                // else's bond: a wallet-code operation whose party's code
                // answered yes at formation and no at resolution, or
                // burned the gas forwarded to it. Its code is
                // asked again, and only a verdict names it. A read failure
                // tells no more than a yes does, and goes where a yes goes:
                // queued again with the rest when the re-reads name someone,
                // dead-lettered with the batch's other wallet-code
                // operations when they name nobody.
                let (code_unread, code_refused): (Vec<_>, Vec<_>) = asked
                    .code_dropped
                    .into_iter()
                    .partition(|(_, why)| why.starts_with(submitter::WALLET_CODE_UNREAD));
                let mut still_funded = asked.kept;
                still_funded.extend(code_unread.into_iter().map(|(op, _)| op));
                // A named party's operations are dead-lettered and the
                // rest re-queued; nobody named, a batch carrying a
                // wallet-code operation dead-letters those operations
                // alone (its party's code may answer an eth_call otherwise
                // than the transaction, or burn the forwarded gas, for
                // free); a batch with neither is isolated by splitting
                // (`classify_deterministic_revert`, `Mempool::isolate`).
                let verdict = submitter::classify_deterministic_revert(
                    &order,
                    still_funded,
                    revoked,
                    unverifiable,
                    code_refused,
                );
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
                    // /status.
                    if !verdict.isolate.is_empty() {
                        warn!(error = %e, ops = verdict.isolate.len(), "Deterministic resolve revert naming nobody — isolating the operations by splitting, NOT re-sending the batch");
                        for (op, why) in mempool.isolate(verdict.isolate).await {
                            dead_letter(failures, &op, why, "Dead-lettered by the isolation").await;
                        }
                    }
                } else {
                    let mut signaled: Vec<Address> = Vec::new();
                    for (op, why, who) in verdict.dead {
                        let note = format!("Named by the refused batch (who: {who:?}) — dead-lettered, re-submittable");
                        dead_letter(failures, &op, why, &note).await;
                        if let Some(who) = who {
                            if !signaled.contains(&who) {
                                signaled.push(who);
                            }
                        }
                    }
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

/// What the chain's latest block answers of a batch's operations
/// ([`ask_the_chain`]), each one taken out with the reason.
struct Asked {
    /// The operations nothing was found against, in their order.
    kept: Vec<PendingOp>,
    /// The commits whose bonds would not pull, each with the party.
    unfunded: submitter::Dropped,
    /// The commits whose bonds could not be read.
    funding_unread: submitter::Dropped,
    /// The wallet-code operations whose party's code refused, or could not
    /// be asked (`submitter::WALLET_CODE_UNREAD`).
    code_dropped: Vec<(PendingOp, String)>,
    /// The commits whose payment fails, each with its payer.
    unpaid: submitter::Dropped,
    /// The commits whose payment could not be asked.
    payment_unread: Vec<(PendingOp, String)>,
}

/// Ask the chain, at the latest block, what a batch of `ops` needs of it: each
/// commit's bonds, each wallet-code operation's yes, each commit's payment.
/// Asked before a batch is proved, and again when the chain refused one. What
/// each answer then does to its operation is the caller's.
async fn ask_the_chain(
    funding: Option<&FundingGate>,
    payments: Option<&PaymentGate>,
    ops: Vec<PendingOp>,
) -> Asked {
    let (ops, unfunded, funding_unread) = submitter::filter_funded_commits(funding, ops).await;
    let (ops, code_dropped) = submitter::filter_wallet_code_ops(funding, ops).await;
    let paid = payment::filter_paid_commits(payments, ops).await;
    Asked {
        kept: paid.kept,
        unfunded,
        funding_unread,
        code_dropped,
        unpaid: paid.unpaid,
        payment_unread: paid.unread,
    }
}

/// Re-queue ops whose batch was not evaluated by the chain; past the
/// re-queue cap an op is dead-lettered instead.
async fn requeue_or_dead_letter(mempool: &Mempool, failures: &FailureLog, ops: Vec<PendingOp>) {
    let note = "Dead-lettered after repeated transient failures";
    for (op, why) in mempool.requeue(ops).await {
        dead_letter(failures, &op, why, note).await;
    }
}

/// Log `note` with why `op` is dead-lettered, and keep the reason on `/status`.
async fn dead_letter(failures: &FailureLog, op: &PendingOp, why: String, note: &str) {
    error!(id = op.id, %why, "{note}");
    failures.record(&[op.id], why).await;
}

/// Dead-letter a batch whole, for a failure of `step` that is no one
/// operation's: `<step> failed: <error>` on `/status` for each.
async fn dead_letter_batch(failures: &FailureLog, ops: &[PendingOp], step: &str, e: &str) {
    let why = api::failed(step, &e);
    error!(%why, ops = ops.len(), "Batch dead-lettered whole");
    failures.record(&ids_of(ops), why).await;
}

/// Filter `valid` again once an operation was taken out of it for good, and
/// dead-letter what was built on that one, `built_on` saying which it was.
async fn refilter_without_dropped(
    relay: &Relay,
    timestamp: u64,
    prev_state: &KernelStateSnapshot,
    valid: Vec<PendingOp>,
    built_on: &str,
) -> Vec<PendingOp> {
    let (again, built) = assembler::filter_applicable_ops(
        relay.chain_id,
        relay.verifying_contract,
        timestamp,
        prev_state,
        valid,
    );
    dead_letter_built_on(&relay.failures, &built, built_on).await;
    again
}

/// Dead-letter each operation left without what it was filtered behind:
/// `<built_on>: <the Core's reason>`.
async fn dead_letter_built_on(
    failures: &FailureLog,
    built: &[(PendingOp, String)],
    built_on: &str,
) {
    for (p, reason) in built {
        let why = format!("{built_on}: {reason}");
        dead_letter(failures, p, why, "Dead-lettered").await;
    }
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
