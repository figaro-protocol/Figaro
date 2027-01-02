//! The batch's cost on chain, and the cap it derives.
//!
//! What a batch costs the chain is what it PUBLISHES — the net positions
//! `settleBatch` transfers and the attestation events it re-emits — plus the proof's verification, the call's fixed
//! execution and the calldata it carries; not the number of operations it
//! proves. The relay bounds a batch by this estimate against the live block
//! gas limit, read at every tick, so the cap follows the chain it runs on
//! (`sdk/src/gasCeilings.ts` gives the direct path the same shape).
//!
//! The per-item constants mirror `test/core/verifier/BatchGasCeilingTest.t.sol`,
//! where they are measured on the pre-fork EVM, checked against live
//! Sepolia receipts, and the allowance over the measurement is stated; the
//! maintainer's gate holds the two copies equal. Each is a ceiling on the
//! chain's charge, never a mean.

use std::convert::Infallible;

use figaro_kernel::types::{BatchEvents, BatchInput, KernelOp, NetPosition};

/// Gas of one net position (the dearer kind, a payout to a fresh balance),
/// its fresh balance storage slot priced as live Sepolia prices state creation
/// (EIP-8037; `BatchGasCeilingTest`, measured on live Sepolia at blocks
/// 12106894 and 12107045). A plain ERC-20's transfer: a token whose
/// transfer costs more is the parties' choice: up to twice this figure a
/// batch lands (`settle_ceiling`), and a batch whose node estimate it
/// carries past the batch's ceiling is refused before the send and isolated
/// by splitting (`submitter::submit_batch`).
pub const SETTLE_GAS_PER_POSITION: u64 = 120_000;
/// Execution gas of one attestation event re-emitted.
pub const SETTLE_GAS_PER_ATTESTATION: u64 = 6_000;
/// The call's execution with nothing to publish.
pub const SETTLE_FIXED_EXEC_GAS: u64 = 105_000;
/// The operation stream's execution — the calldata copy, the keccak over it,
/// the memory it expands into and the `BatchOperations` log that carries it —
/// is linear in its 32-byte words plus a
/// quadratic memory term: `words * SETTLE_GAS_PER_STREAM_WORD
/// + words² / SETTLE_STREAM_QUADRATIC_DIVISOR` (`stream_exec_gas`), each part
/// a ceiling over `BatchGasCeilingTest`'s measurement.
pub const SETTLE_GAS_PER_STREAM_WORD: u64 = 320;
pub const SETTLE_STREAM_QUADRATIC_DIVISOR: u64 = 32;
/// A commit entry read for its events: the decode, the two hashes that
/// derive its ids, the three Core events; a resolved order: the decode, one
/// hash, one event; a resolution: the process event. Ceilings over
/// `BatchGasCeilingTest`'s measurements, mirrored by the lockstep guard.
pub const SETTLE_GAS_PER_STREAM_COMMIT: u64 = 12_000;
pub const SETTLE_GAS_PER_STREAM_RESOLVED_ORDER: u64 = 6_000;
pub const SETTLE_GAS_PER_STREAM_RESOLUTION: u64 = 4_500;
/// A resolution in the wallet-code form beyond the same resolution signed:
/// the payments summed, the digest derived, the buyer's code size read and
/// its `isValidSignature` called, with a minimal wallet's validation.
pub const SETTLE_GAS_PER_STREAM_WALLET_CODE_CHECK: u64 = 15_000;
/// A wallet-code attestation entry beyond its stream bytes: the role read,
/// the target's ids derived, the role's digest, the party's code size read
/// and its `isValidSignature` called with a minimal wallet's validation, and
/// the `Attestation` event the verifier emits on the magic value (the event is
/// not among the batch's attestation events, `SETTLE_GAS_PER_ATTESTATION`).
pub const SETTLE_GAS_PER_STREAM_WALLET_CODE_ATTESTATION: u64 = 24_000;

/// The most gas this relay plans for a buyer's own `isValidSignature` in a
/// wallet-code resolve, beside `SETTLE_GAS_PER_STREAM_WALLET_CODE_CHECK`:
/// enough for a wallet that verifies a P-256 signature in contract code. It
/// is this relay's plan, never the protocol's: the verifier forwards the
/// call all the gas left, and the relay's off-chain check
/// (`submitter::check_wallet_code`) runs the call under this much
/// gas, so a wallet whose code needs more is refused at this relay's door
/// with the reason and can resolve through a relay that plans more, or a
/// batch it submits itself.
pub const WALLET_CODE_EXECUTION_GAS: u64 = 500_000;

/// The longest authorization a wallet-code resolve may carry to this relay,
/// in bytes: a WebAuthn assertion or a handful of guardian signatures fit.
/// The relay's plan, like `WALLET_CODE_EXECUTION_GAS`; the stream's own
/// bound is a `u16` length.
pub const MAX_WALLET_AUTHORIZATION_BYTES: usize = 2_048;

/// What the orders' payments add to a batch's transaction (`payment.rs`):
/// once, the operator account's own `execute`, the balance enforcer's two
/// hooks and the DelegationManager's call with their calldata.
pub const PAYMENT_FIXED_GAS: u64 = 75_000;
/// And for each order, its delegation redeemed and its three shares paid, the
/// delegation's calldata included. A redemption after the first costs about
/// 110,000 gas against the framework's v1.3.0 code, with a signature by the
/// party's key and a fixed ETH allowance; the rest is the first use of an
/// allowance, whose storage slot EIP-8037 prices as new state, and a dearer
/// signature or allowance.
pub const ORDER_PAYMENT_GAS: u64 = 260_000;

/// The gas the payments of `orders` commits are planned at.
pub const fn payments_gas(orders: u64) -> u64 {
    if orders == 0 {
        return 0;
    }
    PAYMENT_FIXED_GAS + orders * ORDER_PAYMENT_GAS
}

/// The most gas an order is charged as its share of a batch: what a batch
/// that commits this order alone is planned at, its payment included. The
/// operator quotes it (`GET /quote`), and an order's share is the batch's
/// estimate over its commits, never past this.
pub const ORDER_GAS_SHARE_MAX: u64 = {
    // The entry's tag, the commitment and the two signatures.
    let stream_bytes = 1
        + figaro_kernel::operation_stream::COMMITMENT_BYTES as u64
        + 2 * figaro_kernel::operation_stream::SIGNATURE_BYTES as u64;
    let items = SettleItems {
        positions: 2,
        stream_words: stream_bytes.div_ceil(32) as usize,
        stream_commits: 1,
        ..SettleItems::NONE
    };
    planned_settle_gas(items, stream_bytes) + payments_gas(1)
};
// A batch of one commit fits every cap this relay starts under.
const _: () = assert!(ORDER_GAS_SHARE_MAX <= MIN_SETTLE_GAS_CAP);

/// The execution gas of an operation stream of `words` 32-byte words.
pub const fn stream_exec_gas(words: u64) -> u64 {
    words * SETTLE_GAS_PER_STREAM_WORD + words * words / SETTLE_STREAM_QUADRATIC_DIVISOR
}
/// The proof's verification by the one SP1 verifier the batch verifier is
/// bound to, read from live receipts.
pub const SETTLE_PROOF_VERIFY_GAS: u64 = 300_000;

/// The share of the block's gas limit a batch may plan on, in percent: the
/// rest is headroom for the limit's block-to-block movement and the one-time
/// premiums a first batch pays (the same figure the SDK's ceilings keep).
pub const GAS_HEADROOM_PCT: u64 = 95;

/// The headroom a `settleBatch` call's gas limit carries over the node's estimate, in
/// percent. A party's wallet code can cost more at inclusion than in the
/// estimate's run (a storage slot the run found warm read cold, a branch on a block
/// field or on `gasleft()`); under a limit set at the estimate the code runs
/// out of the gas forwarded to it, which the verifier reads as a refusal,
/// and the whole batch reverts (`WalletCodeAuthorizationRefused`,
/// `WalletCodeAttestationRefused`). A quarter over the estimate is at least
/// `WALLET_CODE_EXECUTION_GAS` for any `settleBatch` call of two million gas or more,
/// unless the batch's ceiling cuts it.
/// Gas a transaction does not use is not charged, so the headroom costs only
/// the block space it reserves; it is capped at the batch's own ceiling
/// (`settle_ceiling`, `settle_gas_limit`).
pub const SETTLE_GAS_HEADROOM_PCT: u64 = 25;

/// The gas limit a `settleBatch` call is sent with: the node's `estimate` with
/// `SETTLE_GAS_HEADROOM_PCT` over it, capped at `ceiling` (the batch's own,
/// `settle_ceiling`, never past the tick's budget). An estimate above
/// `ceiling` is never sent (`submitter::submit_batch`).
pub fn settle_gas_limit(estimate: u64, ceiling: u64) -> u64 {
    estimate
        .saturating_add(estimate / 100 * SETTLE_GAS_HEADROOM_PCT)
        .min(ceiling)
}

/// The most gas a batch planned at `planned`, with `positions` net
/// positions, may cost the relay: its plan with one more planned transfer
/// per position (`SETTLE_GAS_PER_POSITION`), and the send's headroom over
/// that (`settle_gas_limit`), never past the tick's `budget`.
///
/// The verifier forwards a party's wallet code, and a token's transfer, all
/// the gas left. Code that burns it and still answers yes would land a batch
/// at whatever the relay's ceiling allows, and nothing names that party; a
/// ceiling at the tick's budget made a batch planned at two million gas cost
/// up to the budget. Held to its own plan, such a batch costs the relay at
/// most this ceiling: a node's estimate above it is refused before anything
/// is sent (`submitter::submit_batch`), and the send's gas limit never passes
/// it. The margin of one planned transfer per position lets an honest token
/// whose transfer costs up to twice what a position is planned at land: the
/// parties chose that token, and refusing it would cost them their batch.
/// The quarter over the whole covers the one-time storage a first batch
/// writes, and keeps the send's headroom for wallet code whose cost rises
/// between the estimate and inclusion whenever the estimate is within the
/// plan and its margin.
pub fn settle_ceiling(planned: u64, positions: usize, budget: u64) -> u64 {
    settle_gas_limit(
        planned.saturating_add((positions as u64).saturating_mul(SETTLE_GAS_PER_POSITION)),
        budget,
    )
}

/// The most gas one transaction may take, by default: EIP-7825's cap of
/// 2^24, on a chain that enforces EIP-7825. A chain without it (Sepolia carries larger
/// transactions) is told so by the operator (`SETTLE_GAS_CAP`).
pub const DEFAULT_SETTLE_GAS_CAP: u64 = 16_777_216;

/// The calldata a batch's transaction carries besides its positions and its
/// operation stream, charged as nonzero bytes: the selector, the head words, the proof
/// (`PLONK_PROOF_BYTES`, the larger form), the public values' 256
/// bytes, and the lengths and offsets of the events and the stream — about 2,600 bytes.
const SETTLE_FRAMING_CALLDATA_GAS: u64 =
    (crate::prover::PLONK_PROOF_BYTES as u64 + 1_064) * CALLDATA_NONZERO_BYTE_GAS;

/// The bytes a resolve's operation stream carries per order: the commitment
/// the entry carries whole, the guest encoder's own width.
const RESOLVE_STREAM_ORDER_BYTES: u64 = figaro_kernel::operation_stream::COMMITMENT_BYTES as u64;
/// The bytes a resolve's operation stream carries besides its orders, in
/// the dearer of its two forms, the wallet-code one at the longest
/// authorization this relay takes: the entry's tag, process id, length and
/// count (the guest encoder's `RESOLVE_BY_WALLET_CODE_FIXED_BYTES`) and the
/// authorization (the signed form carries a 65-byte signature in place of
/// the length and the authorization).
const RESOLVE_STREAM_FIXED_BYTES: u64 =
    figaro_kernel::operation_stream::RESOLVE_BY_WALLET_CODE_FIXED_BYTES as u64
        + MAX_WALLET_AUTHORIZATION_BYTES as u64;

/// The gas a resolution of `orders` orders is planned at, in the dearer of
/// its two forms, so that every process this relay admits resolves by its
/// buyer's key or by its buyer's wallet code alike: the fixed cost and
/// framing, a position per order and one for the buyer, the stream — its
/// calldata charged as nonzero bytes and its execution — and the wallet
/// code's check with the execution this relay plans for the wallet.
const fn resolve_settle_gas(orders: u64) -> u64 {
    let stream_bytes = RESOLVE_STREAM_FIXED_BYTES + orders * RESOLVE_STREAM_ORDER_BYTES;
    let items = SettleItems {
        positions: orders as usize + 1,
        stream_words: stream_bytes.div_ceil(32) as usize,
        stream_resolutions: 1,
        stream_resolved_orders: orders as usize,
        stream_wallet_code_checks: 1,
        ..SettleItems::NONE
    };
    planned_settle_gas(items, stream_bytes)
}

/// The gas a settle of `items` is planned at before its batch exists: the
/// fixed cost and framing, each position's calldata, the stream of
/// `stream_bytes` bytes charged as nonzero bytes, and the execution.
const fn planned_settle_gas(items: SettleItems, stream_bytes: u64) -> u64 {
    TX_BASE_GAS
        + SETTLE_FRAMING_CALLDATA_GAS
        + items.positions as u64 * POSITION_CALLDATA_GAS
        + stream_bytes * CALLDATA_NONZERO_BYTE_GAS
        + items.exec_gas()
}

/// The calldata one net position occupies, charged as nonzero bytes: the
/// ceiling the resolve capacity plans with.
const POSITION_CALLDATA_GAS: u64 = 128 * CALLDATA_NONZERO_BYTE_GAS;

/// The least a settle cap can be: a settle resolving a process of one
/// order (two positions, and the one commitment its stream carries) with
/// its framing, in the dearer form. A cap below it would admit no commit at
/// all.
pub const MIN_SETTLE_GAS_CAP: u64 = resolve_settle_gas(1);

/// Calldata gas: a transaction's base cost and the per-byte charge.
const TX_BASE_GAS: u64 = 21_000;
const CALLDATA_ZERO_BYTE_GAS: u64 = 4;
const CALLDATA_NONZERO_BYTE_GAS: u64 = 16;

/// What a batch publishes, counted.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SettleItems {
    pub positions: usize,
    pub attestations: usize,
    /// The operation stream's 32-byte words, rounded up.
    pub stream_words: usize,
    /// The stream's commit entries, each read for its ids and events.
    pub stream_commits: usize,
    /// The orders the stream's resolutions name, each read for its event.
    pub stream_resolved_orders: usize,
    /// The stream's resolution entries, each a process event.
    pub stream_resolutions: usize,
    /// The stream's wallet-code resolutions, each a check of the buyer's
    /// code, planned with the wallet's own execution.
    pub stream_wallet_code_checks: usize,
    /// The stream's wallet-code attestations (`0x05`), each a check of the
    /// party's code and its event, planned with the wallet's own execution.
    pub stream_wallet_code_attestations: usize,
}

impl SettleItems {
    /// A batch that publishes nothing (`Default`, in a constant).
    const NONE: Self = Self {
        positions: 0,
        attestations: 0,
        stream_words: 0,
        stream_commits: 0,
        stream_resolved_orders: 0,
        stream_resolutions: 0,
        stream_wallet_code_checks: 0,
        stream_wallet_code_attestations: 0,
    };

    /// The gas a settle of these items is planned to execute, its calldata
    /// not counted.
    const fn exec_gas(&self) -> u64 {
        SETTLE_PROOF_VERIFY_GAS
            + SETTLE_FIXED_EXEC_GAS
            + self.positions as u64 * SETTLE_GAS_PER_POSITION
            + self.attestations as u64 * SETTLE_GAS_PER_ATTESTATION
            + stream_exec_gas(self.stream_words as u64)
            + self.stream_commits as u64 * SETTLE_GAS_PER_STREAM_COMMIT
            + self.stream_resolved_orders as u64 * SETTLE_GAS_PER_STREAM_RESOLVED_ORDER
            + self.stream_resolutions as u64 * SETTLE_GAS_PER_STREAM_RESOLUTION
            + self.stream_wallet_code_checks as u64
                * (SETTLE_GAS_PER_STREAM_WALLET_CODE_CHECK + WALLET_CODE_EXECUTION_GAS)
            + self.stream_wallet_code_attestations as u64
                * (SETTLE_GAS_PER_STREAM_WALLET_CODE_ATTESTATION + WALLET_CODE_EXECUTION_GAS)
    }

    /// The items of an executed batch.
    pub fn of(positions: &[NetPosition], events: &BatchEvents) -> Self {
        Self {
            positions: positions.len(),
            attestations: events.attestations.len(),
            ..Self::NONE
        }
    }

    /// The items with the operation stream counted: its bytes, and the
    /// entries the verifier reads for events.
    pub fn with_stream(mut self, bytes: usize, operations: &[KernelOp]) -> Self {
        self.stream_words = bytes.div_ceil(32);
        for op in operations {
            match op {
                KernelOp::Commit { .. } => self.stream_commits += 1,
                KernelOp::Resolve { commitments, .. } => {
                    self.stream_resolutions += 1;
                    self.stream_resolved_orders += commitments.len();
                }
                KernelOp::ResolveByWalletCode { commitments, .. } => {
                    self.stream_resolutions += 1;
                    self.stream_resolved_orders += commitments.len();
                    self.stream_wallet_code_checks += 1;
                }
                KernelOp::AttestByWalletCode { .. } => self.stream_wallet_code_attestations += 1,
                _ => {}
            }
        }
        self
    }
}

/// The gas the calldata itself costs: the base and the per-byte charge.
pub fn calldata_gas(calldata: &[u8]) -> u64 {
    let zero = calldata.iter().filter(|b| **b == 0).count() as u64;
    let nonzero = calldata.len() as u64 - zero;
    TX_BASE_GAS + zero * CALLDATA_ZERO_BYTE_GAS + nonzero * CALLDATA_NONZERO_BYTE_GAS
}

/// The gas a settle of these items is planned on, with this calldata:
/// a ceiling on the chain's charge.
pub fn settle_gas_estimate(calldata: &[u8], items: SettleItems) -> u64 {
    calldata_gas(calldata) + items.exec_gas()
}

/// The gas a batch may plan on in a block with this limit, under the
/// chain's cap on one transaction.
pub fn settle_gas_budget(block_gas_limit: u64, settle_gas_cap: u64) -> u64 {
    (block_gas_limit / 100 * GAS_HEADROOM_PCT).min(settle_gas_cap)
}

/// Why a relay cannot run under `settle_gas_cap` on a chain whose blocks
/// hold `block_gas_limit`: the cap must sit under the limit with the
/// headroom a tick plans with (`settle_gas_budget`), or a process admitted
/// under the cap has a resolve no tick could settle.
pub fn refuse_settle_cap(settle_gas_cap: u64, block_gas_limit: u64) -> Result<(), String> {
    if settle_gas_cap > settle_gas_budget(block_gas_limit, u64::MAX) {
        return Err(format!(
            "SETTLE_GAS_CAP is not below {GAS_HEADROOM_PCT} percent of the chain's block gas limit"
        ));
    }
    Ok(())
}

/// The most orders a batch-path process may hold for its resolve to fit
/// one settle under `cap`: a resolve nets at most one position per order
/// and one for the buyer, each with its calldata, and publishes each
/// order's commitment in its operation stream, over the transaction's fixed
/// cost, its framing and the stream's own entry. A commit that would grow a process past this is
/// refused at batch formation
/// (`assembler::filter_commits_within_resolve_capacity`): a process past it
/// has no resolve any relay on the chain can settle, and its bonds would
/// stay where they are. The bound is the configured cap's, stable across
/// ticks, never a tick's budget: a process outlives the tick it was
/// admitted on.
pub fn max_orders_in_one_settle(cap: u64) -> usize {
    // `resolve_settle_gas` grows with the orders, so the bound is found by
    // bisection on it: the largest count whose resolve plans under the cap.
    if resolve_settle_gas(1) > cap {
        return 0;
    }
    let (mut lo, mut hi) = (1u64, 1u64); // lo fits
    while resolve_settle_gas(hi) <= cap {
        lo = hi;
        hi *= 2;
    }
    let fits = |orders| Ok::<_, Infallible>(resolve_settle_gas(orders) <= cap);
    let Ok(most) = last_fitting(lo, hi, fits);
    most as usize
}

/// The last count that fits, by bisection between `lo`, which fits, and
/// `hi`, which does not.
fn last_fitting<E>(
    mut lo: u64,
    mut hi: u64,
    mut fits: impl FnMut(u64) -> Result<bool, E>,
) -> Result<u64, E> {
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if fits(mid)? {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Ok(lo)
}

/// The largest prefix length in `0..=n` the batch fits at, found by
/// bisection: the estimate grows with the prefix, so a fitting prefix has
/// every shorter prefix fitting too. The full length is tried first — the
/// common case costs one execution — and the empty prefix always fits.
fn largest_fitting_prefix<F>(n: usize, mut fits: F) -> Result<usize, String>
where
    F: FnMut(usize) -> Result<bool, String>,
{
    if n == 0 || fits(n)? {
        return Ok(n);
    }
    Ok(last_fitting(0, n as u64, |len| fits(len as usize))? as usize)
}

/// A batch's operations planned under the budget.
#[derive(Debug)]
pub struct PlannedOps {
    /// The batch, its operations cut to the budget.
    pub batch: BatchInput,
    /// The first operation, when it did not fit the chain's cap as a batch
    /// of ONE, with the gas it was planned at: nothing any relay on the
    /// chain can settle. The batch then keeps no operation, and
    /// `given_back` holds the rest, for the caller to filter again without
    /// it — the order they were filtered into may have built on it — and
    /// plan anew.
    pub unfit: Option<(KernelOp, u64)>,
    /// The operations after the kept prefix, in their order: they wait.
    pub given_back: Vec<KernelOp>,
}

/// The batch's operations cut to the budget: the longest prefix of the
/// execution order whose settle is planned under the tick's `budget`.
/// Each operation of the execution order applies on its own, but a
/// longer prefix can still fail to plan: figaro-kernel sums each wallet's
/// deposits and payouts across the batch with checked arithmetic, and two
/// resolves that each pass can pay one wallet past 2^256 together. Those
/// sums only grow with the prefix, so a prefix that fails to plan is read
/// as one that does not fit: the operations from the first that fails go
/// back and wait, and none is refused for what the others add. Only the
/// first operation's own failure is an error. The first operation is probed alone
/// first, against `cap`, the chain's bound on one transaction and the
/// bound commits were admitted under: one that does not fit the cap on its
/// own would stand at the front of the queue and empty every batch after
/// it, so it is returned as unfit and nothing is planned behind it until
/// the caller has filtered the rest without it. One that fits the cap but
/// not the tick's budget waits: the prefix is then empty and it is given
/// back with the rest. `estimate` gives the settle gas of a batch.
pub fn trim_ops_to_budget<F>(
    mut batch: BatchInput,
    cap: u64,
    budget: u64,
    mut estimate: F,
) -> Result<PlannedOps, String>
where
    F: FnMut(&BatchInput) -> Result<u64, String>,
{
    let mut ops = std::mem::take(&mut batch.operations);
    let mut probe = batch.clone();
    let planned_at =
        |probe: &mut BatchInput, ops: &[KernelOp], estimate: &mut F| -> Result<u64, String> {
            probe.operations = ops.to_vec();
            estimate(probe)
        };
    if !ops.is_empty() {
        let first_alone = planned_at(&mut probe, &ops[..1], &mut estimate)?;
        if first_alone > cap {
            let first = ops.remove(0);
            return Ok(PlannedOps {
                batch,
                unfit: Some((first, first_alone)),
                given_back: ops,
            });
        }
    }
    let n = ops.len();
    let kept = largest_fitting_prefix(n, |len| {
        Ok(planned_at(&mut probe, &ops[..len], &mut estimate)
            .is_ok_and(|planned| planned <= budget))
    })?;
    let given_back = ops.split_off(kept);
    batch.operations = ops;
    Ok(PlannedOps {
        batch,
        unfit: None,
        given_back,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calldata_gas_charges_the_base_and_each_byte_by_kind() {
        assert_eq!(calldata_gas(&[]), 21_000);
        assert_eq!(calldata_gas(&[0, 0, 1, 2]), 21_000 + 2 * 4 + 2 * 16);
    }

    #[test]
    fn the_estimate_is_the_sum_of_its_parts() {
        let items = SettleItems {
            positions: 2,
            attestations: 1,
            stream_words: 0,
            stream_commits: 0,
            stream_resolved_orders: 0,
            stream_resolutions: 0,
            stream_wallet_code_checks: 1,
            stream_wallet_code_attestations: 1,
        };
        assert_eq!(
            settle_gas_estimate(&[1], items),
            21_016
                + 300_000
                + 105_000
                + 2 * SETTLE_GAS_PER_POSITION
                + 6_000
                + 15_000
                + 500_000
                + 24_000
                + 500_000
        );
    }

    #[test]
    fn a_batchs_ceiling_is_its_plan_with_a_transfer_per_position_and_a_quarter_never_past_the_budget(
    ) {
        // Two positions over a plan of two million: one more planned
        // transfer each, then a quarter over the whole.
        assert_eq!(
            settle_ceiling(2_000_000, 2, 16_777_216),
            (2_000_000 + 2 * SETTLE_GAS_PER_POSITION) / 4 * 5
        );
        // Never past the tick's budget.
        assert_eq!(settle_ceiling(15_000_000, 10, 16_777_216), 16_777_216);
        // A batch with no position keeps the quarter over its plan.
        assert_eq!(settle_ceiling(800_000, 0, u64::MAX), 1_000_000);
        // A token whose transfer costs twice the planned one fits, with the
        // send's headroom intact over the estimate it gives.
        let (planned, positions) = (2_000_000, 5);
        let dearer = planned + positions as u64 * SETTLE_GAS_PER_POSITION;
        let ceiling = settle_ceiling(planned, positions, u64::MAX);
        assert!(dearer <= ceiling);
        assert_eq!(
            settle_gas_limit(dearer, ceiling),
            dearer + dearer / 100 * SETTLE_GAS_HEADROOM_PCT
        );
    }

    #[test]
    fn the_budget_keeps_the_headroom_under_the_transaction_cap() {
        assert_eq!(settle_gas_budget(30_000_000, u64::MAX), 28_500_000);
        assert_eq!(
            settle_gas_budget(60_000_000, DEFAULT_SETTLE_GAS_CAP),
            16_777_216
        );
        assert_eq!(settle_gas_budget(200_000_000, u64::MAX), 190_000_000);
    }

    #[test]
    fn a_settle_cap_is_refused_past_the_blocks_headroom_and_not_at_it() {
        let most = settle_gas_budget(30_000_000, u64::MAX);
        assert_eq!(
            refuse_settle_cap(most, 30_000_000),
            Ok(()),
            "a cap at the headroom runs"
        );
        assert!(
            refuse_settle_cap(most + 1, 30_000_000).is_err(),
            "a cap past the headroom is refused"
        );
    }

    #[test]
    fn an_operation_planned_at_the_cap_is_fit_and_one_gas_past_it_is_not() {
        let cap = DEFAULT_SETTLE_GAS_CAP;
        for (planned, unfit) in [(cap, false), (cap + 1, true)] {
            let batch = figaro_prove_test::build_canonical_batch_input();
            let trimmed = trim_ops_to_budget(batch, cap, cap, |_| Ok(planned)).unwrap();
            assert_eq!(trimmed.unfit.is_some(), unfit, "planned at {planned}");
        }
    }

    #[test]
    fn the_resolve_capacity_is_one_position_an_order_and_one_for_the_buyer_over_the_framing() {
        // A resolve of n orders nets n + 1 positions and publishes n
        // commitments in its stream; the bound is the largest n whose
        // resolve plans under the cap, in the dearer of its two forms (the
        // wallet-code one, with the wallet's planned execution), so a
        // process admitted resolves by its buyer's key or its buyer's code.
        assert_eq!(max_orders_in_one_settle(resolve_settle_gas(1) - 1), 0);
        assert_eq!(max_orders_in_one_settle(resolve_settle_gas(1)), 1);
        assert_eq!(max_orders_in_one_settle(resolve_settle_gas(2)), 2);
        assert_eq!(max_orders_in_one_settle(resolve_settle_gas(7) - 1), 6);
        assert_eq!(max_orders_in_one_settle(DEFAULT_SETTLE_GAS_CAP), 115);
        assert!(
            resolve_settle_gas(115) <= DEFAULT_SETTLE_GAS_CAP
                && resolve_settle_gas(116) > DEFAULT_SETTLE_GAS_CAP
        );
        // The least cap admits a process of one order, and no less.
        assert_eq!(MIN_SETTLE_GAS_CAP, 1_298_439);
        assert_eq!(max_orders_in_one_settle(MIN_SETTLE_GAS_CAP), 1);
        assert_eq!(max_orders_in_one_settle(MIN_SETTLE_GAS_CAP - 1), 0);
    }

    /// The stream bytes a resolve is planned at are the bytes the guest's
    /// encoder writes for the dearer form: a wallet-code resolve at the
    /// longest authorization this relay takes, of one order and of three.
    #[test]
    fn the_planned_resolve_stream_bytes_are_the_encoders() {
        use figaro_kernel::operation_stream::encode_operation_stream;
        let order = figaro_prove_test::canonical_commitment();
        for orders in [1usize, 3] {
            let op = KernelOp::ResolveByWalletCode {
                process_id: alloy_primitives::B256::repeat_byte(7),
                running_total: alloy_primitives::U256::ZERO,
                commitments: vec![order.clone(); orders],
                authorization: vec![0xab; MAX_WALLET_AUTHORIZATION_BYTES].into(),
            };
            let bytes = encode_operation_stream(&[op]);
            assert_eq!(
                bytes.len() as u64,
                RESOLVE_STREAM_FIXED_BYTES + orders as u64 * RESOLVE_STREAM_ORDER_BYTES,
                "{orders} orders"
            );
        }
    }

    #[test]
    fn the_prefix_search_finds_the_largest_fit_with_few_probes() {
        let mut probes = 0;
        let kept = largest_fitting_prefix(100, |len| {
            probes += 1;
            Ok(len <= 37)
        })
        .unwrap();
        assert_eq!(kept, 37);
        assert!(probes <= 9, "{probes} probes for 100");
        assert_eq!(largest_fitting_prefix(100, |_| Ok(true)).unwrap(), 100);
        assert_eq!(largest_fitting_prefix(100, |len| Ok(len == 0)).unwrap(), 0);
        assert_eq!(largest_fitting_prefix(0, |_| Ok(false)).unwrap(), 0);
    }
}
