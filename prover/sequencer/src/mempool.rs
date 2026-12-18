/// Mempool — holds pending signed operations until they are assembled
/// into a batch.
///
/// Pre-checks are advisory only. The proof enforces all invariants.
/// Pre-checks exist to reject clearly invalid operations early and
/// avoid wasting prover compute. The attestation gate is the mirror's own
/// `validate_attestation_witness` — the exact function the guest runs, the
/// leaf's inclusion under the signed agreement — so mempool acceptance and
/// in-proof acceptance cannot drift.
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

use alloy_primitives::{keccak256, B256};

use figaro_kernel::eip712::*;
use figaro_kernel::kernel::{
    attest_digest, derive_commitment_ids, order_hash_in, validate_attestation_witness,
    verify_attestation_signer, verify_commit_signatures,
};
use figaro_kernel::types::*;

/// Default cap on pending operations. The mempool is a PUBLIC,
/// unauthenticated surface — it must be bounded.
pub const DEFAULT_MAX_PENDING_OPS: usize = 10_000;
/// Default cap on pending usage claims (their own queue, own cap).
pub const DEFAULT_MAX_PENDING_USAGE: usize = 10_000;

/// A submitted operation with its unique ID for tracking and its
/// semantic dedup key (see [`Mempool::op_key`]).
#[derive(Clone, Debug)]
pub struct PendingOp {
    pub id: u64,
    pub key: B256,
    pub op: KernelOp,
    /// When batch formation first deferred this operation ([`Mempool::defer`]);
    /// `None` until then. The time rides on the operation, so it is gone
    /// when the operation lands or is dead-lettered, a resubmission starts
    /// with none, and it is kept apart from the transient re-queue's count.
    pub deferred_since: Option<Instant>,
    /// The keys of the deferred operations this one was filtered behind
    /// ([`Mempool::refilter_behind_deferred`]): each one without which it no
    /// longer applies against the landed state — an order it names, or an
    /// earlier sub-order whose payment its cumulative value counts; past
    /// [`MAX_DEPENDENCY_RERUNS`] re-runs in a tick, every deferred or
    /// following commit of a process it touches that precedes it. It moved
    /// with them, and it is dead-lettered with any of them. Empty until
    /// then; it rides on the operation through its deferrals and is cleared
    /// when the operation is given back or re-queued.
    pub behind: Vec<B256>,
}

/// What [`Mempool::refilter_behind_deferred`] returns.
#[derive(Debug)]
pub struct Refiltered {
    /// The operations kept, in a working execution order.
    pub kept: Vec<PendingOp>,
    /// The operations that apply again once the deferred ones are restored,
    /// each marked with what it was filtered behind.
    pub follow: Vec<PendingOp>,
    /// The operations built on one dropped for good, each with its reason.
    pub dropped: Vec<(PendingOp, String)>,
    /// How many times the operation filter was run again to mark them.
    pub reruns: usize,
}

/// Result of an accepted submission.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Admission {
    pub id: u64,
    /// True when the same submission was already pending — the original
    /// acknowledgment is returned and nothing is enqueued twice.
    pub duplicate: bool,
}

/// Why a submission was refused. `Full` is a capacity signal (retry after
/// the next batch drains the queue); `Invalid` is a rejection of the
/// submission itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SubmitError {
    Invalid(String),
    Full,
}

impl std::fmt::Display for SubmitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SubmitError::Invalid(e) => write!(f, "{e}"),
            SubmitError::Full => write!(f, "mempool full — retry after the next batch resolves"),
        }
    }
}

/// Thread-safe operation mempool.
#[derive(Clone)]
pub struct Mempool {
    inner: Arc<Mutex<MempoolInner>>,
    chain_id: u64,
    verifying_contract: alloy_primitives::Address,
    max_pending_ops: usize,
    max_pending_usage: usize,
    max_requeues: u32,
    defer_window: Duration,
}

struct MempoolInner {
    pending: VecDeque<PendingOp>,
    /// Dedup index over the pending op queue: semantic key → assigned id.
    /// Cleared on drain — idempotency covers the pending window; once a
    /// batch resolves, a re-submission is dropped by the stateful assembler
    /// filter instead (the mirror state already carries the effect).
    index: HashMap<B256, u64>,
    /// Usage claims awaiting the next batch. Kept in their OWN queue, not
    /// interleaved with ops: a claim is not a FigaroCore operation, it changes
    /// no FigaroCore state, and the guest applies every claim after every op
    /// (against the post-state) so the two orderings are independent.
    pending_usage: VecDeque<UsageClaim>,
    /// Dedup index over pending usage claims (hash of the claim's
    /// canonical JSON). Cleared on drain, like `index`.
    usage_index: HashSet<B256>,
    /// How many times each pending key has been re-queued after a transient
    /// submission failure. Cleared on a fresh admission, and at a drain for
    /// every key neither queued nor drained by it; consulted by `requeue`,
    /// which dead-letters a key past `max_requeues`.
    requeues: HashMap<B256, u32>,
    /// Operations batch formation deferred ([`Mempool::defer`]), in groups,
    /// oldest first: each operation touches one process, so each group is
    /// one process's deferrals of one tick, an operation with what was
    /// filtered into an order behind it. They wait apart from `pending` and are drained again
    /// only into the room `pending` leaves empty, a group whole; their keys
    /// stay in `index`. A group decides what is drained together and nothing
    /// else: each operation expires on its own window.
    deferred: VecDeque<Vec<PendingOp>>,
    /// The root commits queued, deferred or drained by the latest drain, by
    /// the process each opens: its key and its buyer, the process's root
    /// buyer. Admission reads it for a process the landed state does not
    /// hold yet ([`Mempool::refuse_unknown`]); each drain keeps the entries
    /// whose key is queued or drained by it.
    queued_roots: HashMap<B256, (B256, alloy_primitives::Address)>,
    /// The keys the latest drain took: operations in flight, in a batch not
    /// yet landed.
    in_flight: HashSet<B256>,
    /// The isolation ([`Mempool::isolate`]): sets of a batch the chain
    /// refused naming nobody, oldest first, each drained alone as a batch of
    /// its own ahead of the queue; their keys stay in `index`.
    isolating: VecDeque<Suspect>,
    /// The splits left to each refused batch the isolation is splitting, by
    /// the id [`Suspect::origin`] carries.
    split_budgets: HashMap<u64, u32>,
    /// The set the latest drain took from the isolation, if it took one: its
    /// origin, so a refusal of it spends that batch's budget.
    isolating_in_flight: Option<u64>,
    next_origin: u64,
    /// How many refused batches each key has entered the isolation from, a
    /// fresh origin each ([`MAX_ISOLATION_ROUNDS`]). Kept, as `requeues`, for
    /// a key still queued or just drained.
    isolation_rounds: HashMap<B256, u32>,
    next_id: u64,
}

/// A set of operations whose batch the chain refused naming nobody, waiting
/// to be tried alone.
#[derive(Debug)]
struct Suspect {
    ops: Vec<PendingOp>,
    /// The refused batch the set was split from.
    origin: u64,
}

impl MempoolInner {
    fn deferred_len(&self) -> usize {
        self.deferred.iter().map(Vec::len).sum()
    }

    fn isolating_len(&self) -> usize {
        self.isolating.iter().map(|s| s.ops.len()).sum()
    }
}

/// Re-queues a transiently failed op survives before it is dead-lettered.
/// Transient means the chain never evaluated the batch (transport trouble),
/// so the op is still valid — but an op that keeps failing to land is not
/// re-proved forever; after this many attempts it is surfaced on `/status`
/// and left for re-submission.
pub const DEFAULT_MAX_REQUEUES: u32 = 3;

/// The most times one batch formation runs the operation filter again to
/// mark what follows a deferred commit ([`Mempool::refilter_behind_deferred`]).
/// Each run is the filter over one drain group of at most `MAX_BATCH_OPS`
/// operations (100 by default) against that group's slice of the landed
/// state; 32 runs is the work of a third of a full drain's worth of
/// candidates judged exactly. Past it, a group is marked conservatively
/// instead: an operation that follows rides behind every deferred or
/// following commit of a process it touches that precedes it.
pub const MAX_DEPENDENCY_RERUNS: usize = 32;

/// How long an operation batch formation deferred waits, from its first
/// deferral, before it is dead-lettered. A bound in time, never in attempts:
/// a deferred operation is retried only when the queue leaves room, so an
/// attempt count would expire it early on an idle relay and never on a busy
/// one. Ten minutes covers a dependency queued past the drain's cut, or
/// carried by a batch still in flight, at the defaults.
pub const DEFAULT_DEFER_WINDOW: Duration = Duration::from_secs(600);

/// What the isolation's split budget adds to the log2 of the refused
/// batch's size ([`split_budget`]). Halving finds one operation that reverts
/// alone in ⌈log2 n⌉ splits; two offenders in a batch of `MAX_BATCH_OPS` (100)
/// need at most 13, under the budget of 15 this gives. Each split costs two
/// `settleBatch` calls, each a proof, so the constant is the bound on the extra work a
/// refusal naming nobody can cause: at most the batch and two `settleBatch` calls per
/// split.
pub const ISOLATION_SPLIT_SLACK: u32 = 8;

/// How many refused batches one operation may enter the isolation from.
/// A set the isolation drains can leave it without landing — given back
/// when the tick's gas budget cuts it, deferred, or re-queued after a
/// transient failure — and join a fresh batch, with a fresh split budget;
/// past this many such rounds the operation is dead-lettered, so no
/// operation re-enters the isolation forever.
pub const MAX_ISOLATION_ROUNDS: u32 = 3;

/// The splits the isolation may spend on a refused batch of `n` operations:
/// ⌈log2 n⌉ + [`ISOLATION_SPLIT_SLACK`].
pub fn split_budget(n: usize) -> u32 {
    (n.max(1) as u64).next_power_of_two().trailing_zeros() + ISOLATION_SPLIT_SLACK
}

impl Mempool {
    pub fn new(chain_id: u64, verifying_contract: alloy_primitives::Address) -> Self {
        Self::with_caps(
            chain_id,
            verifying_contract,
            DEFAULT_MAX_PENDING_OPS,
            DEFAULT_MAX_PENDING_USAGE,
        )
    }

    /// Construct with explicit queue caps.
    ///
    /// Eviction policy (deterministic): **the arriving item is the one
    /// evicted** — at capacity, new submissions are refused with
    /// [`SubmitError::Full`]. An acknowledged submission is NEVER silently
    /// dropped: once an id is returned, the op stays queued until a batch
    /// drains it (and is re-queued, cap-exempt, if resolution fails
    /// transiently). Any evict-the-oldest policy would make the
    /// acknowledgment a lie on a public endpoint.
    pub fn with_caps(
        chain_id: u64,
        verifying_contract: alloy_primitives::Address,
        max_pending_ops: usize,
        max_pending_usage: usize,
    ) -> Self {
        Self {
            inner: Arc::new(Mutex::new(MempoolInner {
                pending: VecDeque::new(),
                index: HashMap::new(),
                pending_usage: VecDeque::new(),
                usage_index: HashSet::new(),
                requeues: HashMap::new(),
                deferred: VecDeque::new(),
                queued_roots: HashMap::new(),
                in_flight: HashSet::new(),
                isolating: VecDeque::new(),
                split_budgets: HashMap::new(),
                isolating_in_flight: None,
                next_origin: 1,
                isolation_rounds: HashMap::new(),
                next_id: 1,
            })),
            chain_id,
            verifying_contract,
            max_pending_ops,
            max_pending_usage,
            max_requeues: DEFAULT_MAX_REQUEUES,
            defer_window: DEFAULT_DEFER_WINDOW,
        }
    }

    /// The deferral's window (see [`DEFAULT_DEFER_WINDOW`]).
    pub fn with_defer_window(mut self, window: Duration) -> Self {
        self.defer_window = window;
        self
    }

    /// Submit a signed operation. Idempotent within the pending window:
    /// re-submitting an op with the same semantic key returns the original
    /// id with `duplicate: true` and enqueues nothing.
    pub async fn submit(&self, op: KernelOp) -> Result<Admission, SubmitError> {
        // Pre-check: verify signatures are well-formed
        self.pre_check(&op).map_err(SubmitError::Invalid)?;

        let key = self.op_key(&op);
        let mut inner = self.inner.lock().await;
        if let Some(&id) = inner.index.get(&key) {
            return Ok(Admission {
                id,
                duplicate: true,
            });
        }
        // A deferred operation is still pending: the cap bounds both.
        if inner.pending.len() + inner.deferred_len() + inner.isolating_len()
            >= self.max_pending_ops
        {
            return Err(SubmitError::Full);
        }
        let id = inner.next_id;
        inner.next_id += 1;
        inner.index.insert(key, id);
        inner.requeues.remove(&key);
        if let KernelOp::Commit { commitment, .. } = &op {
            if commitment.process_id == B256::ZERO {
                let domain = domain_separator(self.chain_id, self.verifying_contract);
                let process_id = derive_commitment_ids(&domain, commitment).1;
                inner
                    .queued_roots
                    .insert(process_id, (key, commitment.buyer));
            }
        }
        inner.pending.push_back(PendingOp {
            id,
            key,
            op,
            deferred_since: None,
            behind: Vec::new(),
        });
        Ok(Admission {
            id,
            duplicate: false,
        })
    }

    /// Semantic dedup key: the on-chain identity of the op's effect, not
    /// its byte encoding — so a re-signed duplicate (ECDSA signatures are
    /// not unique per digest) still deduplicates.
    ///
    /// The key covers every input the proof or the verifier judges: a
    /// resolve's signer (admission checks it against the root buyer of a
    /// held or queued process, and it stays in the key) and its order list, an
    /// attestation's clause data hash (the guest opens the leaf it names
    /// against the signed agreement). Two submissions
    /// share a slot only when both are accepted or both are refused, so one
    /// that will be refused never makes the one that will be accepted a
    /// duplicate.
    fn op_key(&self, op: &KernelOp) -> B256 {
        let domain = domain_separator(self.chain_id, self.verifying_contract);
        let mut buf: Vec<u8> = Vec::new();
        match op {
            KernelOp::Commit { commitment, .. } => {
                return commit_key(&derive_commitment_ids(&domain, commitment).0);
            }
            KernelOp::Resolve {
                process_id,
                running_total,
                commitments,
                buyer_sig,
            } => {
                buf.extend_from_slice(b"resolve");
                buf.extend_from_slice(process_id.as_slice());
                buf.extend_from_slice(&running_total.to_be_bytes::<32>());
                // Admission checks the signer against the root buyer of a
                // held or queued process (`refuse_unknown`); the signer
                // stays in the key.
                if let Ok(signer) = resolve_signer(&domain, process_id, running_total, buyer_sig) {
                    buf.extend_from_slice(signer.as_slice());
                }
                // The signature covers the process id and the cumulative
                // value; the order list rides unsigned and the proof refuses
                // an incomplete one.
                for commitment in commitments {
                    let (order_hash, _) = derive_commitment_ids(&domain, commitment);
                    buf.extend_from_slice(order_hash.as_slice());
                }
            }
            KernelOp::ResolveByWalletCode {
                process_id,
                running_total,
                commitments,
                authorization,
            } => {
                // The buyer's code judges the bytes, at resolution: they are
                // in the key, so bytes the code refuses never make bytes it
                // validates a duplicate.
                buf.extend_from_slice(b"resolve-by-wallet-code");
                buf.extend_from_slice(process_id.as_slice());
                buf.extend_from_slice(&running_total.to_be_bytes::<32>());
                buf.extend_from_slice(keccak256(authorization).as_slice());
                for commitment in commitments {
                    let (order_hash, _) = derive_commitment_ids(&domain, commitment);
                    buf.extend_from_slice(order_hash.as_slice());
                }
            }
            KernelOp::AttestAsSeller {
                target,
                clause_id,
                stage,
                content_ref,
                proof,
                ..
            } => {
                let (order_hash, _) = derive_commitment_ids(&domain, target);
                buf.extend_from_slice(b"attest-seller");
                buf.extend_from_slice(order_hash.as_slice());
                buf.extend_from_slice(clause_id.as_slice());
                buf.push(*stage);
                buf.extend_from_slice(content_ref.as_slice());
                witness_key(&mut buf, proof);
            }
            KernelOp::AttestAsBuyer {
                target,
                clause_id,
                stage,
                content_ref,
                proof,
                ..
            } => {
                let (order_hash, _) = derive_commitment_ids(&domain, target);
                buf.extend_from_slice(b"attest-buyer");
                buf.extend_from_slice(order_hash.as_slice());
                buf.extend_from_slice(clause_id.as_slice());
                buf.push(*stage);
                buf.extend_from_slice(content_ref.as_slice());
                witness_key(&mut buf, proof);
            }
            KernelOp::AttestByWalletCode {
                role,
                target,
                clause_id,
                stage,
                content_ref,
                authorization,
                proof,
            } => {
                // The party's code judges the bytes, at resolution: they are
                // in the key, as a wallet-code resolve's are, so bytes the
                // code refuses never make bytes it validates a duplicate.
                let (order_hash, _) = derive_commitment_ids(&domain, target);
                buf.extend_from_slice(b"attest-by-wallet-code");
                buf.push(role.code());
                buf.extend_from_slice(order_hash.as_slice());
                buf.extend_from_slice(clause_id.as_slice());
                buf.push(*stage);
                buf.extend_from_slice(content_ref.as_slice());
                buf.extend_from_slice(keccak256(authorization).as_slice());
                witness_key(&mut buf, proof);
            }
        }
        keccak256(&buf)
    }

    /// Submit an RPGF usage claim for an order the batch path has resolved.
    ///
    /// Claims are SUBMITTED, never derived here — exactly as attestation
    /// witnesses are. The sequencer holds no agreements: it sees commitment
    /// structs, whose `checkout_hash` is a root, not the clauses. Whoever
    /// holds the agreement (a party, or the designer of the process design,
    /// since this is how a designer's work gets counted) supplies, for a
    /// process's first order, the provenance leaf's two keys and its
    /// inclusion proof. Nothing is trusted either way — the guest re-proves
    /// resolution and inclusion, and the counter enforces the reward's own
    /// gates on chain.
    ///
    /// Only the cheap stateless checks run here; everything else is
    /// state-dependent and belongs to the proof.
    ///
    /// Idempotent within the pending window (keyed by the claim's canonical
    /// JSON): a duplicate returns the current pending count and enqueues
    /// nothing. Bounded by `max_pending_usage` with the same
    /// evict-the-newcomer policy as ops.
    pub async fn submit_usage_claim(&self, claim: UsageClaim) -> Result<usize, SubmitError> {
        if claim.order.checkout_hash == alloy_primitives::B256::ZERO {
            return Err(SubmitError::Invalid(
                "usage claim order carries no checkout hash".to_string(),
            ));
        }
        if let Some(p) = &claim.provenance {
            if claim.order.process_id != alloy_primitives::B256::ZERO {
                return Err(SubmitError::Invalid(
                    "a usage claim names a process design only through its process's first order (signed processId zero)".to_string(),
                ));
            }
            if p.process_design_hash == alloy_primitives::B256::ZERO {
                return Err(SubmitError::Invalid(
                    "a usage claim's provenance names a zero process design".to_string(),
                ));
            }
        }
        let key = claim_key(&claim);
        let mut inner = self.inner.lock().await;
        if inner.usage_index.contains(&key) {
            return Ok(inner.pending_usage.len());
        }
        if inner.pending_usage.len() >= self.max_pending_usage {
            return Err(SubmitError::Full);
        }
        inner.usage_index.insert(key);
        inner.pending_usage.push_back(claim);
        Ok(inner.pending_usage.len())
    }

    /// Drain all pending operations for batch assembly. Clears the dedup
    /// index: idempotency covers the pending window only.
    pub async fn drain(&self) -> Vec<PendingOp> {
        self.drain_up_to(usize::MAX).await
    }

    /// Drain at most `max` operations, oldest first, for one batch: the
    /// queue first, then the deferred groups, oldest first, each whole, into
    /// the room the queue left — a deferred operation never displaces a
    /// queued one. The rest stay where they were, deduplicated as before; the
    /// drained ones leave the dedup index.
    pub async fn drain_up_to(&self, max: usize) -> Vec<PendingOp> {
        let mut inner = self.inner.lock().await;
        // The isolation's oldest set goes alone, ahead of everything: mixed
        // with other operations, a refusal would name nothing again.
        inner.isolating_in_flight = None;
        if let Some(mut suspect) = inner.isolating.pop_front() {
            if suspect.ops.len() > max {
                let rest = suspect.ops.split_off(max);
                inner.isolating.push_front(Suspect {
                    ops: rest,
                    origin: suspect.origin,
                });
            }
            inner.isolating_in_flight = Some(suspect.origin);
            let drained = suspect.ops;
            return Self::took(&mut inner, drained);
        }
        let take = max.min(inner.pending.len());
        let mut drained: Vec<PendingOp> = inner.pending.drain(..take).collect();
        let mut room = max - take;
        if room > 0 && !inner.deferred.is_empty() {
            let mut waiting = VecDeque::with_capacity(inner.deferred.len());
            while let Some(group) = inner.deferred.pop_front() {
                if group.len() <= room {
                    room -= group.len();
                    drained.extend(group);
                } else {
                    waiting.push_back(group);
                }
            }
            inner.deferred = waiting;
        }
        Self::took(&mut inner, drained)
    }

    /// The drain's bookkeeping: the drained keys leave the dedup index and
    /// become the ones in flight.
    fn took(inner: &mut MempoolInner, drained: Vec<PendingOp>) -> Vec<PendingOp> {
        for op in &drained {
            inner.index.remove(&op.key);
        }
        // A re-queue count is kept for an operation still queued, or drained
        // now and re-queued only after this batch; an operation drained before
        // and not re-queued since has landed or been dropped, and its count
        // goes with it.
        let drained_keys: HashSet<B256> = drained.iter().map(|op| op.key).collect();
        let MempoolInner {
            requeues,
            index,
            queued_roots,
            ..
        } = &mut *inner;
        requeues.retain(|key, _| index.contains_key(key) || drained_keys.contains(key));
        queued_roots.retain(|_, (key, _)| index.contains_key(key) || drained_keys.contains(key));
        inner.in_flight = drained_keys.clone();
        // A budget is kept while a set of its batch waits or is in flight.
        let MempoolInner {
            split_budgets,
            isolating,
            isolating_in_flight,
            isolation_rounds,
            index,
            ..
        } = &mut *inner;
        split_budgets.retain(|origin, _| {
            *isolating_in_flight == Some(*origin) || isolating.iter().any(|s| s.origin == *origin)
        });
        isolation_rounds.retain(|key, _| index.contains_key(key) || drained_keys.contains(key));
        drained
    }

    /// Defer the operations batch formation could not use this tick — one
    /// that applies against no order of its drain, a commit whose funding
    /// could not be read, and what was filtered into an order behind either
    /// — apart from the queue (drained again only into the room the queue
    /// leaves, [`Mempool::drain_up_to`]), in drain groups: each operation
    /// touches one process (`touched_processes`), so a group is one
    /// process's operations. The groups decide what is drained
    /// together and nothing else. Each operation keeps the time it was first
    /// deferred; one deferred for the window or longer since then is not
    /// deferred but returned, with the reason, for the caller to
    /// dead-letter, and so is what was filtered behind it
    /// ([`PendingOp::behind`]), transitively — never the rest of its group.
    /// Deferring spends nothing of the re-queue's count. A copy resubmitted
    /// while the operation was drained is dropped: the deferred one holds the
    /// key, and a resubmission is a duplicate of it. Cap-exempt: these were
    /// already acknowledged.
    pub async fn defer(&self, mut ops: Vec<PendingOp>, now: Instant) -> Vec<(PendingOp, String)> {
        for op in &mut ops {
            op.deferred_since.get_or_insert(now);
        }
        let (ops, expired) = self.take_expired(ops, now);
        let groups = self.group_by_process(ops);
        let mut inner = self.inner.lock().await;
        for group in groups {
            for op in &group {
                if inner.index.contains_key(&op.key) {
                    inner.pending.retain(|queued| queued.key != op.key);
                }
                inner.index.insert(op.key, op.id);
            }
            inner.deferred.push_back(group);
        }
        expired
    }

    /// Take every deferred operation whose window has passed since its own
    /// first deferral, retried or not, and what was filtered behind it,
    /// transitively, for the caller to dead-letter; their keys are freed.
    /// What is left of a group is grouped again, in the group's place. An
    /// operation and what was filtered behind it touch the same process, so
    /// they share a group, and each group is judged alone.
    pub async fn expire_deferred(&self, now: Instant) -> Vec<(PendingOp, String)> {
        let mut inner = self.inner.lock().await;
        let mut expired = Vec::new();
        let groups = std::mem::take(&mut inner.deferred);
        for group in groups {
            let (kept, gone) = self.take_expired(group, now);
            for (op, _) in &gone {
                inner.index.remove(&op.key);
            }
            if gone.is_empty() {
                inner.deferred.push_back(kept);
            } else {
                inner.deferred.extend(self.group_by_process(kept));
            }
            expired.extend(gone);
        }
        expired
    }

    /// Split `ops` into those that stay and those past the window since their
    /// own first deferral, with what was filtered behind one of those,
    /// transitively, each with its reason. The kept keep their order.
    fn take_expired(
        &self,
        ops: Vec<PendingOp>,
        now: Instant,
    ) -> (Vec<PendingOp>, Vec<(PendingOp, String)>) {
        let late = |op: &PendingOp| {
            op.deferred_since
                .is_some_and(|since| now.saturating_duration_since(since) >= self.defer_window)
        };
        let mut gone: HashSet<B256> = ops.iter().filter(|op| late(op)).map(|op| op.key).collect();
        loop {
            let more: Vec<B256> = ops
                .iter()
                .filter(|op| !gone.contains(&op.key) && op.behind.iter().any(|k| gone.contains(k)))
                .map(|op| op.key)
                .collect();
            if more.is_empty() {
                break;
            }
            gone.extend(more);
        }
        let mut kept = Vec::with_capacity(ops.len());
        let mut expired = Vec::new();
        for op in ops {
            if !gone.contains(&op.key) {
                kept.push(op);
            } else if late(&op) {
                expired.push((op, self.expiry_reason()));
            } else {
                let why = format!(
                    "filtered at batch formation behind an operation dead-lettered at its deferral window: {}",
                    self.expiry_reason()
                );
                expired.push((op, why));
            }
        }
        (kept, expired)
    }

    /// The orders an operation names: a commit's own, a resolve's listed
    /// orders under its process, an attestation's target order. Each hash
    /// binds its process.
    fn touched_orders(&self, op: &KernelOp) -> Vec<B256> {
        let domain = domain_separator(self.chain_id, self.verifying_contract);
        let order = |c: &Commitment| derive_commitment_ids(&domain, c).0;
        match op {
            KernelOp::Commit { commitment, .. } => vec![order(commitment)],
            KernelOp::Resolve {
                process_id,
                commitments,
                ..
            }
            | KernelOp::ResolveByWalletCode {
                process_id,
                commitments,
                ..
            } => commitments
                .iter()
                .map(|c| order_hash_in(process_id, c))
                .collect(),
            KernelOp::AttestAsSeller { target, .. }
            | KernelOp::AttestAsBuyer { target, .. }
            | KernelOp::AttestByWalletCode { target, .. } => vec![order(target)],
        }
    }

    /// The slice of `state` a group of operations reads: the processes they
    /// touch and the orders they name. The Core's rules read nothing else
    /// for an operation — a commit reads its process and its own order, an
    /// attestation its target order, a resolve its process and listed
    /// orders — so an operation applies against the slice exactly as
    /// against the whole.
    fn group_state(&self, state: &KernelStateSnapshot, group: &[PendingOp]) -> KernelStateSnapshot {
        let processes: HashSet<B256> = group
            .iter()
            .flat_map(|p| self.touched_processes(&p.op))
            .collect();
        let orders: HashSet<B256> = group
            .iter()
            .flat_map(|p| self.touched_orders(&p.op))
            .collect();
        KernelStateSnapshot {
            processes: state
                .processes
                .iter()
                .filter(|(p, _)| processes.contains(p))
                .cloned()
                .collect(),
            order_status: state
                .order_status
                .iter()
                .filter(|(o, _)| orders.contains(o))
                .cloned()
                .collect(),
        }
    }

    /// The processes an operation touches: a commit's own (a root order's
    /// derived from its struct), a resolve's, an attestation's target
    /// order's process.
    fn touched_processes(&self, op: &KernelOp) -> Vec<B256> {
        let domain = domain_separator(self.chain_id, self.verifying_contract);
        let process = |c: &Commitment| derive_commitment_ids(&domain, c).1;
        match op {
            KernelOp::Commit { commitment, .. } => vec![process(commitment)],
            KernelOp::Resolve { process_id, .. }
            | KernelOp::ResolveByWalletCode { process_id, .. } => vec![*process_id],
            KernelOp::AttestAsSeller { target, .. }
            | KernelOp::AttestAsBuyer { target, .. }
            | KernelOp::AttestByWalletCode { target, .. } => vec![process(target)],
        }
    }

    /// [`crate::assembler::refilter_after_drops`], with each operation that
    /// follows the `deferred` ones marked with what it was filtered behind
    /// ([`PendingOp::behind`]).
    pub fn refilter_behind_deferred(
        &self,
        block_timestamp: u64,
        prev_state: &KernelStateSnapshot,
        valid: Vec<PendingOp>,
        deferred: &[PendingOp],
    ) -> Refiltered {
        let (kept, mut follow, dropped) = crate::assembler::refilter_after_drops(
            self.chain_id,
            self.verifying_contract,
            block_timestamp,
            prev_state,
            valid,
            deferred,
        );
        let reruns = self.mark_behind(block_timestamp, prev_state, &kept, &mut follow, deferred);
        Refiltered {
            kept,
            follow,
            dropped,
            reruns,
        }
    }

    /// Mark, on each of `follow`, the operations it was filtered behind:
    /// each commit among `deferred` and the rest of `follow` without which it
    /// no longer applies. Only a commit is a candidate: only a commit creates
    /// a process, an order or a step of a process's cumulative value, the
    /// state holds no attestation, and taking out a resolve never makes
    /// another operation fail. Judged by the filter itself — the operation
    /// filter run again over each candidate's drain group with the candidate
    /// taken out — so the edge is the semantic dependency, whatever the
    /// operation names: a sub-order whose cumulative value counts an earlier
    /// sub-order's payment rides behind that sub-order, though it names only
    /// the process; an operation that applies without the candidate is never
    /// marked behind it. Each re-run reads the group's slice of the landed
    /// state (`group_state`), never the whole of it. At most
    /// [`MAX_DEPENDENCY_RERUNS`] re-runs: a group whose candidates would
    /// pass the cap is marked conservatively instead — an operation that
    /// follows rides behind every deferred or following commit of a process
    /// it touches that precedes it (any such commit, for an operation that
    /// is not a commit; one of lower cumulative value, for a commit). That
    /// mark can only join an operation to commits of its own processes.
    /// Added to what it already carries; transitive edges are followed at
    /// expiry. Returns the number of re-runs.
    fn mark_behind(
        &self,
        block_timestamp: u64,
        prev_state: &KernelStateSnapshot,
        kept: &[PendingOp],
        follow: &mut [PendingOp],
        deferred: &[PendingOp],
    ) -> usize {
        if follow.is_empty() {
            return 0;
        }
        let domain = domain_separator(self.chain_id, self.verifying_contract);
        let follow_keys: HashSet<B256> = follow.iter().map(|p| p.key).collect();
        let is_commit = |p: &PendingOp| matches!(p.op, KernelOp::Commit { .. });
        let candidates: HashSet<B256> = deferred
            .iter()
            .chain(follow.iter())
            .filter(|p| is_commit(p))
            .map(|p| p.key)
            .collect();
        let all: Vec<PendingOp> = kept
            .iter()
            .chain(deferred)
            .chain(follow.iter())
            .cloned()
            .collect();
        let mut reruns = 0;
        let mut edges: HashMap<B256, Vec<B256>> = HashMap::new();
        for group in self.group_by_process(all) {
            if !group.iter().any(|p| follow_keys.contains(&p.key)) {
                continue;
            }
            let group_candidates: Vec<&PendingOp> = group
                .iter()
                .filter(|p| candidates.contains(&p.key))
                .collect();
            if reruns + group_candidates.len() > MAX_DEPENDENCY_RERUNS {
                // Past the cap: the conservative mark.
                for f in group.iter().filter(|p| follow_keys.contains(&p.key)) {
                    let touched: HashSet<B256> =
                        self.touched_processes(&f.op).into_iter().collect();
                    for c in &group_candidates {
                        if c.key != f.key && commit_precedes(&domain, &c.op, &f.op, &touched) {
                            edges.entry(f.key).or_default().push(c.key);
                        }
                    }
                }
                continue;
            }
            let state = self.group_state(prev_state, &group);
            for x in group_candidates {
                reruns += 1;
                let without: Vec<PendingOp> =
                    group.iter().filter(|p| p.key != x.key).cloned().collect();
                let (applies, _) = crate::assembler::filter_applicable_ops(
                    self.chain_id,
                    self.verifying_contract,
                    block_timestamp,
                    &state,
                    without,
                );
                let applies: HashSet<B256> = applies.iter().map(|p| p.key).collect();
                for f in group
                    .iter()
                    .filter(|p| follow_keys.contains(&p.key) && p.key != x.key)
                {
                    if !applies.contains(&f.key) {
                        edges.entry(f.key).or_default().push(x.key);
                    }
                }
            }
        }
        for p in follow.iter_mut() {
            for key in edges.remove(&p.key).unwrap_or_default() {
                if !p.behind.contains(&key) {
                    p.behind.push(key);
                }
            }
        }
        reruns
    }

    /// Partition `ops` into groups that touch a common process, transitively.
    /// Each operation touches one process, so a group is one process's
    /// operations. Groups are ordered by their first operation, and each
    /// keeps the operations' order.
    fn group_by_process(&self, ops: Vec<PendingOp>) -> Vec<Vec<PendingOp>> {
        // Each group: the processes it touches, and its operations' positions.
        let mut groups: Vec<(HashSet<B256>, Vec<usize>)> = Vec::new();
        for (at, op) in ops.iter().enumerate() {
            let touched: HashSet<B256> = self.touched_processes(&op.op).into_iter().collect();
            let mut joined = (touched, vec![at]);
            let mut kept = Vec::with_capacity(groups.len());
            for group in groups {
                if group.0.is_disjoint(&joined.0) {
                    kept.push(group);
                } else {
                    joined.0.extend(group.0);
                    joined.1.extend(group.1);
                }
            }
            kept.push(joined);
            groups = kept;
        }
        for group in &mut groups {
            group.1.sort_unstable();
        }
        groups.sort_unstable_by_key(|group| group.1[0]);
        let mut slots: Vec<Option<PendingOp>> = ops.into_iter().map(Some).collect();
        groups
            .into_iter()
            .map(|(_, at)| at.into_iter().filter_map(|i| slots[i].take()).collect())
            .collect()
    }

    fn expiry_reason(&self) -> String {
        format!(
            "deferred at batch formation and not applied within {}s of its first deferral — its dependency never came, or its funding could not be read; dead-lettered, re-submittable",
            self.defer_window.as_secs()
        )
    }

    /// Drain all pending usage claims for batch assembly.
    pub async fn drain_usage(&self) -> Vec<UsageClaim> {
        let mut inner = self.inner.lock().await;
        inner.usage_index.clear();
        inner.pending_usage.drain(..).collect()
    }

    /// Re-queue usage claims at the front (e.g. after a failed prove).
    /// Cap-exempt: these were already acknowledged.
    pub async fn requeue_usage(&self, claims: Vec<UsageClaim>) {
        let mut inner = self.inner.lock().await;
        for claim in claims.into_iter().rev() {
            inner.usage_index.insert(claim_key(&claim));
            inner.pending_usage.push_front(claim);
        }
    }

    /// Number of pending usage claims.
    pub async fn usage_len(&self) -> usize {
        self.inner.lock().await.pending_usage.len()
    }

    /// Give operations back to the front of the mempool, in their order,
    /// untried: a batch cut to the block's gas budget returns the operations
    /// it did not take, and they wait for the next tick as if never drained.
    /// No attempt is counted — nothing was sent.
    /// An operation resubmitted meanwhile (the drain had freed its key) is
    /// dropped from where it was queued: the copy given back stands at the
    /// front, in the order the operations behind it were filtered into. The
    /// resubmission's id then names nothing; the operation lands under the
    /// id it was first given, and a submitter follows it by its key.
    pub async fn give_back(&self, ops: Vec<PendingOp>) {
        let mut inner = self.inner.lock().await;
        for mut op in ops.into_iter().rev() {
            op.behind.clear();
            if inner.index.contains_key(&op.key) {
                inner.pending.retain(|queued| queued.key != op.key);
            }
            inner.index.insert(op.key, op.id);
            inner.pending.push_front(op);
        }
    }

    /// Re-queue operations at the front of the mempool after a transient
    /// submission failure. Preserves original ordering. Cap-exempt: these
    /// were already acknowledged. An op re-queued more than `max_requeues`
    /// times is not re-queued but returned, with the reason, for the caller
    /// to dead-letter — a batch that never lands is not re-proved forever.
    /// A copy resubmitted meanwhile is dropped, as [`Mempool::give_back`]
    /// drops one.
    pub async fn requeue(&self, ops: Vec<PendingOp>) -> Vec<(PendingOp, String)> {
        let mut inner = self.inner.lock().await;
        let mut dropped = Vec::new();
        for mut op in ops.into_iter().rev() {
            op.behind.clear();
            let attempts = inner.requeues.entry(op.key).or_insert(0);
            *attempts += 1;
            if *attempts > self.max_requeues {
                let attempts = *attempts - 1;
                inner.requeues.remove(&op.key);
                dropped.push((
                    op,
                    format!(
                        "re-queued {attempts} times after transient submission failures without landing; dead-lettered, re-submittable"
                    ),
                ));
                continue;
            }
            if inner.index.contains_key(&op.key) {
                inner.pending.retain(|queued| queued.key != op.key);
            }
            inner.index.insert(op.key, op.id);
            inner.pending.push_front(op);
        }
        dropped.reverse();
        dropped
    }

    /// Isolate the operations of the latest drain's batch, which the chain
    /// refused while nobody was named (`submitter::classify_deterministic_revert`):
    /// within the split budget, no operation is dead-lettered for a revert it
    /// may not have caused.
    /// One operation refused alone reverts on its own, and is returned with
    /// the reason for the caller to dead-letter. More are split into halves
    /// of their order (the execution order, so a half never builds on the
    /// one after it), which wait apart at the front, ahead of the queue, and
    /// are each drained alone as a batch of its own ([`Mempool::drain_up_to`]),
    /// spending one split of the refused batch's budget ([`split_budget`],
    /// set from the size of the batch first refused). With no split left the
    /// set is returned, each operation with the reason, dead-lettered
    /// unattributed. Spends nothing of the re-queue's count; a copy
    /// resubmitted meanwhile is dropped, as [`Mempool::give_back`] drops one.
    pub async fn isolate(&self, ops: Vec<PendingOp>) -> Vec<(PendingOp, String)> {
        if ops.is_empty() {
            return Vec::new();
        }
        let mut inner = self.inner.lock().await;
        let origin = match inner.isolating_in_flight.take() {
            Some(origin) => origin,
            None => {
                // A fresh refused batch: each operation's round counts, and
                // one past the rounds is dead-lettered before any split.
                let mut past = Vec::new();
                let mut kept = Vec::with_capacity(ops.len());
                for op in ops {
                    let rounds = {
                        let r = inner.isolation_rounds.entry(op.key).or_insert(0);
                        *r += 1;
                        *r
                    };
                    if rounds > MAX_ISOLATION_ROUNDS {
                        let why = format!(
                            "entered the isolation from {rounds} refused batches without landing; dead-lettered, re-submittable"
                        );
                        inner.isolation_rounds.remove(&op.key);
                        past.push((op, why));
                    } else {
                        kept.push(op);
                    }
                }
                if !past.is_empty() {
                    let mut rest = self.isolate_fresh(&mut inner, kept);
                    past.append(&mut rest);
                    return past;
                }
                return self.isolate_fresh(&mut inner, kept);
            }
        };
        Self::split(&mut inner, origin, ops)
    }

    /// A fresh refused batch's operations: a new origin, its budget.
    fn isolate_fresh(
        &self,
        inner: &mut MempoolInner,
        ops: Vec<PendingOp>,
    ) -> Vec<(PendingOp, String)> {
        if ops.is_empty() {
            return Vec::new();
        }
        let origin = inner.next_origin;
        inner.next_origin += 1;
        inner.split_budgets.insert(origin, split_budget(ops.len()));
        Self::split(inner, origin, ops)
    }

    /// The refused set of `origin`: one operation dead-lettered alone, more
    /// split while the budget lasts, the rest dead-lettered unattributed.
    fn split(
        inner: &mut MempoolInner,
        origin: u64,
        mut ops: Vec<PendingOp>,
    ) -> Vec<(PendingOp, String)> {
        if ops.len() == 1 {
            let op = ops.pop().unwrap();
            let why = "the chain refused a batch of this operation alone and named nobody: it reverts on its own — dead-lettered, re-submittable".to_string();
            return vec![(op, why)];
        }
        let left = inner.split_budgets.get(&origin).copied().unwrap_or(0);
        if left == 0 {
            let n = ops.len();
            let why = format!(
                "ISOLATION CAP: the chain refused this operation's batch and named nobody, and the split budget ran out with this set of {n} still refused; dead-lettered unattributed, re-submittable — it may not be the operation that reverts"
            );
            return ops.into_iter().map(|op| (op, why.clone())).collect();
        }
        inner.split_budgets.insert(origin, left - 1);
        let second = ops.split_off(ops.len().div_ceil(2));
        for half in [second, ops] {
            for op in &half {
                if inner.index.contains_key(&op.key) {
                    inner.pending.retain(|queued| queued.key != op.key);
                }
                inner.index.insert(op.key, op.id);
            }
            let half = half
                .into_iter()
                .map(|mut op| {
                    op.behind.clear();
                    op
                })
                .collect();
            inner.isolating.push_front(Suspect { ops: half, origin });
        }
        Vec::new()
    }

    /// Number of operations waiting in the isolation, a set in flight not
    /// counted: what `/status` reports as `isolating_ops`.
    pub async fn isolating_len(&self) -> usize {
        self.inner.lock().await.isolating_len()
    }

    /// Number of pending operations, the deferred and the isolated among them.
    pub async fn len(&self) -> usize {
        let inner = self.inner.lock().await;
        inner.pending.len() + inner.deferred_len() + inner.isolating_len()
    }

    /// Refuse an operation whose process or order this relay can verify
    /// nowhere: neither the landed state (`held`) holds it nor a root commit
    /// queued, deferred or in flight opens it. A resolve is refused unless
    /// its signature recovers to the process's root buyer — the landed
    /// state's, or the queued root commit's buyer; an attestation unless its
    /// target order is active in the landed state or its commit is queued or
    /// in flight; a sub-order or a wallet-code resolve unless its process is
    /// held or queued. A root commit opens its own process and passes. An
    /// operation that names a process nobody committed would otherwise wait
    /// out the deferral window in the queue at no cost to its sender; it is
    /// re-submittable once its commit is.
    pub async fn refuse_unknown(
        &self,
        op: &KernelOp,
        held: &crate::state::StateMirror,
    ) -> Result<(), String> {
        let domain = domain_separator(self.chain_id, self.verifying_contract);
        let root_buyer = |process_id: B256| async move {
            match held.root_buyer(&process_id).await {
                Some(buyer) => Some(buyer),
                None => self
                    .inner
                    .lock()
                    .await
                    .queued_roots
                    .get(&process_id)
                    .map(|(_, buyer)| *buyer),
            }
        };
        let unknown = |what: &str, id: &B256| {
            format!("{what} {id} is one this relay neither holds nor has queued; submit its commit first")
        };
        match op {
            KernelOp::Commit { commitment, .. } => {
                if commitment.process_id != B256::ZERO
                    && root_buyer(commitment.process_id).await.is_none()
                {
                    return Err(unknown("the sub-order's process", &commitment.process_id));
                }
                Ok(())
            }
            KernelOp::Resolve {
                process_id,
                running_total,
                buyer_sig,
                ..
            } => {
                let Some(buyer) = root_buyer(*process_id).await else {
                    return Err(unknown("the resolve's process", process_id));
                };
                let signer = resolve_signer(&domain, process_id, running_total, buyer_sig)
                    .map_err(|e| format!("invalid resolve signature: {e}"))?;
                if signer != buyer {
                    return Err(format!(
                        "resolve signed by {signer}, not the process's root buyer {buyer} — the Core refuses it (NotProcessBuyer)"
                    ));
                }
                Ok(())
            }
            KernelOp::ResolveByWalletCode { process_id, .. } => {
                if root_buyer(*process_id).await.is_none() {
                    return Err(unknown("the resolve's process", process_id));
                }
                Ok(())
            }
            KernelOp::AttestAsSeller { target, .. }
            | KernelOp::AttestAsBuyer { target, .. }
            | KernelOp::AttestByWalletCode { target, .. } => {
                let order_hash = derive_commitment_ids(&domain, target).0;
                if held.order_active(&order_hash).await {
                    return Ok(());
                }
                let key = commit_key(&order_hash);
                let inner = self.inner.lock().await;
                if inner.index.contains_key(&key) || inner.in_flight.contains(&key) {
                    return Ok(());
                }
                Err(unknown("the attestation's order", &order_hash))
            }
        }
    }

    /// Pre-check: verify EIP-712 signature validity and (for
    /// attestations) run the mirror's witness gates before accepting into
    /// the mempool. State-dependent checks (order active, process match,
    /// root-buyer identity) cannot run here — the proof enforces them.
    pub fn pre_check(&self, op: &KernelOp) -> Result<(), String> {
        let domain = domain_separator(self.chain_id, self.verifying_contract);

        match op {
            KernelOp::Commit {
                commitment,
                buyer_sig,
                seller_sig,
            } => {
                // The guest's own gate (`apply_commit` calls it).
                verify_commit_signatures(&domain, commitment, buyer_sig, seller_sig)
                    .map_err(|e| format!("commit signature gate rejected: {e}"))?;
                Ok(())
            }
            KernelOp::Resolve {
                process_id,
                running_total,
                commitments,
                buyer_sig,
            } => {
                resolve_signer(&domain, process_id, running_total, buyer_sig)
                    .map_err(|e| format!("invalid resolve signature: {e}"))?;
                // Note: we can't check rootBuyer match without state — the
                // proof enforces this. Pre-check only verifies sig is valid.
                refuse_an_order_listed_twice(process_id, commitments)
            }
            KernelOp::ResolveByWalletCode {
                process_id,
                commitments,
                authorization,
                ..
            } => {
                // The bytes are the buyer's code's to judge, at resolution;
                // the relay asks the same code against the chain at its door
                // and again at batch formation
                // (`submitter::check_wallet_code`). Here: the length
                // this relay plans for, and the listing.
                if authorization.len() > crate::gas::MAX_WALLET_AUTHORIZATION_BYTES {
                    return Err(format!(
                        "wallet-code authorization of {} bytes is longer than the {} this relay plans a resolve for",
                        authorization.len(),
                        crate::gas::MAX_WALLET_AUTHORIZATION_BYTES
                    ));
                }
                refuse_an_order_listed_twice(process_id, commitments)
            }
            KernelOp::AttestAsSeller {
                target,
                clause_id,
                stage,
                content_ref,
                seller_sig,
                proof,
            } => signed_attestation_gates(
                &domain,
                AttesterRole::Seller,
                target,
                clause_id,
                *stage,
                content_ref,
                seller_sig,
                proof,
            ),
            KernelOp::AttestAsBuyer {
                target,
                clause_id,
                stage,
                content_ref,
                buyer_sig,
                proof,
            } => signed_attestation_gates(
                &domain,
                AttesterRole::Buyer,
                target,
                clause_id,
                *stage,
                content_ref,
                buyer_sig,
                proof,
            ),
            KernelOp::AttestByWalletCode {
                target,
                clause_id,
                authorization,
                proof,
                ..
            } => {
                // The bytes are the party's code's to judge, at resolution;
                // the relay asks the same code at its door and again at batch
                // formation (`submitter::check_wallet_code`). Here: the
                // length this relay plans for, and the witness gate the
                // guest runs, as for the signed form.
                if authorization.len() > crate::gas::MAX_WALLET_AUTHORIZATION_BYTES {
                    return Err(format!(
                        "wallet-code authorization of {} bytes is longer than the {} this relay plans an attestation for",
                        authorization.len(),
                        crate::gas::MAX_WALLET_AUTHORIZATION_BYTES
                    ));
                }
                validate_attestation_witness(proof, clause_id, &target.checkout_hash)
                    .map_err(|e| format!("attestation witness gate rejected: {e}"))?;
                Ok(())
            }
        }
    }
}

/// An order listed twice never applies, whatever the state: the Core
/// resolves the first listing and reads the second as not committed
/// (`OrderNotCommitted`). The list rides unsigned, so this is refused at the
/// door, never deferred. Each listed order's hash is the guest's
/// (`order_hash_in`).
fn refuse_an_order_listed_twice(
    process_id: &B256,
    commitments: &[Commitment],
) -> Result<(), String> {
    let mut listed = HashSet::with_capacity(commitments.len());
    for c in commitments {
        let order_hash = order_hash_in(process_id, c);
        if !listed.insert(order_hash) {
            return Err(format!(
                "resolve lists order {order_hash} twice — the Core resolves an order once and refuses the second listing (OrderNotCommitted)"
            ));
        }
    }
    Ok(())
}

/// The wallet a resolve's signature recovers: the signer of the
/// `ResolveProcess` digest over `process_id` and `running_total` under
/// `domain`, as the guest recovers it.
fn resolve_signer(
    domain: &B256,
    process_id: &B256,
    running_total: &alloy_primitives::U256,
    buyer_sig: &Signature,
) -> Result<alloy_primitives::Address, KernelError> {
    let digest = resolve_digest(domain, process_id, running_total);
    recover_signer(&digest, buyer_sig)
}

/// A signed attestation's stateless gates, the guest's own: the signature
/// over the role's digest (`attest_digest`) recovers the role's party
/// (`verify_attestation_signer`), and the leaf opens under the target's
/// signed agreement (`validate_attestation_witness`).
#[allow(clippy::too_many_arguments)]
fn signed_attestation_gates(
    domain: &B256,
    role: AttesterRole,
    target: &Commitment,
    clause_id: &B256,
    stage: u8,
    content_ref: &B256,
    signature: &Signature,
    proof: &AttestationWitness,
) -> Result<(), String> {
    let (order_hash, process_id) = derive_commitment_ids(domain, target);
    let digest = attest_digest(
        domain,
        role,
        &process_id,
        &order_hash,
        clause_id,
        stage,
        content_ref,
    );
    let party = role.party(target);
    verify_attestation_signer(&digest, party, signature).map_err(|e| {
        format!("attestation signer gate rejected: {e}: the signature does not recover the target's {role:?}, {party}")
    })?;
    validate_attestation_witness(proof, clause_id, &target.checkout_hash)
        .map_err(|e| format!("attestation witness gate rejected: {e}"))
}

/// A commit's dedup key: its order hash ([`Mempool::op_key`]).
fn commit_key(order_hash: &B256) -> B256 {
    let mut buf = b"commit".to_vec();
    buf.extend_from_slice(order_hash.as_slice());
    keccak256(&buf)
}

/// The part of an attestation's dedup key its witness contributes: the
/// clauseData hash.
fn witness_key(buf: &mut Vec<u8>, witness: &AttestationWitness) {
    buf.extend_from_slice(witness.clause_data_hash.as_slice());
}

/// Whether the commit `c` precedes `f` in a process `f` touches: `c` is a
/// commit of one of `touched`, and `f` is not a commit, or is one of lower
/// cumulative value in that process.
fn commit_precedes(domain: &B256, c: &KernelOp, f: &KernelOp, touched: &HashSet<B256>) -> bool {
    let KernelOp::Commit { commitment: c, .. } = c else {
        return false;
    };
    let process = derive_commitment_ids(domain, c).1;
    if !touched.contains(&process) {
        return false;
    }
    match f {
        KernelOp::Commit { commitment: f, .. } => c.running_total < f.running_total,
        _ => true,
    }
}

/// Dedup key for a usage claim: hash of its canonical JSON. A claim has no
/// signature of its own (the guest re-proves everything), so byte identity
/// is the right notion of "same claim".
fn claim_key(claim: &UsageClaim) -> B256 {
    keccak256(serde_json::to_vec(claim).expect("UsageClaim serializes"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use figaro_prove_test::build_canonical_batch_input;
    use figaro_test_support::{CHAIN_ID, CORE};

    /// An op re-queued once, drained again, and not re-queued (its batch is
    /// on chain, or the relay refused it): the next drain holds no count for
    /// it. A count the map keeps for a landed key is memory a public door
    /// lets anyone grow; the map is read here, beside it.
    #[tokio::test]
    async fn a_requeued_operation_that_drains_and_is_not_requeued_leaves_no_count() {
        let mp = Mempool::new(CHAIN_ID, CORE);
        let ops = build_canonical_batch_input().operations;
        mp.submit(ops[0].clone()).await.unwrap();
        let drained = mp.drain().await;
        assert!(mp.requeue(drained).await.is_empty());
        assert_eq!(mp.inner.lock().await.requeues.len(), 1);
        assert_eq!(mp.drain().await.len(), 1, "drained again; its batch lands");
        mp.submit(ops[1].clone()).await.unwrap();
        assert_eq!(mp.drain().await.len(), 1, "the next tick drains another op");
        assert_eq!(
            mp.inner.lock().await.requeues.len(),
            0,
            "the landed op's count is gone"
        );
    }
}
