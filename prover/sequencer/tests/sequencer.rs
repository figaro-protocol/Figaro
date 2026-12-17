//! Sequencer unit + integration tests: mempool pre-checks (signatures +
//! the mirror's witness gates), state mirror, assembler filtering, HTTP
//! API, and the mempool→assemble→mirror→advance pipeline.
//!
//! Fixtures come from `figaro-prove-test`'s canonical batch — the same
//! witness-based ops the guest program executes — so mempool acceptance
//! is tested against exactly the shapes the proof enforces.

use alloy_primitives::{keccak256, Address, B256};
use axum::body::Body;
use axum::http::{Request, StatusCode};
use tower::util::ServiceExt;

use figaro_kernel::eip712::*;
use figaro_kernel::kernel::{
    apply_batch_with_state, compute_positions_hash, derive_commitment_ids, provenance_leaf_bytes,
};
use figaro_kernel::state::KernelState;
use figaro_kernel::types::*;
use figaro_prove_test::{
    build_canonical_batch_input, make_signing_key, sign_commitment, sign_digest, BUYER, BUYER_KEY,
    CHAIN_ID, CORE, SELLER1, SELLER1_KEY,
};
use figaro_sequencer::api::{self, record_dropped, ApiConfig, AppState, FailureLog};
use figaro_sequencer::assembler::{self, UsageContext};
use figaro_sequencer::gas::{self, SettleItems};
use figaro_sequencer::mempool::{Mempool, PendingOp, Refiltered, SubmitError};
use figaro_sequencer::state::{held_state_for, Held, NextState, StateMirror, StateStore};
use figaro_sequencer::submitter::settle_calldata;

fn mempool() -> Mempool {
    Mempool::new(CHAIN_ID, CORE)
}

/// The canonical ops: [Commit, AttestAsSeller, AttestAsBuyer, Resolve].
fn canonical_ops() -> Vec<KernelOp> {
    build_canonical_batch_input().operations
}

fn empty_snapshot() -> KernelStateSnapshot {
    KernelStateSnapshot {
        processes: vec![],
        order_status: vec![],
    }
}

// ── Mempool: signature pre-checks ─────────────────────────────────

/// The door's signature gates are the guest's own: each operation fed to
/// `Mempool::pre_check` and to the rules the guest runs
/// (`apply_operations`, after the order it names is committed) gets the
/// same verdict, an accepted one and a refused one of each signed kind, and
/// a refusal at the door names the guest's error.
#[test]
fn the_door_s_signature_gates_give_the_guest_s_verdict() {
    use figaro_kernel::kernel::apply_operations;
    use figaro_kernel::state::KernelState;
    let ops = canonical_ops();
    let swap_sigs = |op: &KernelOp| match op.clone() {
        KernelOp::Commit {
            commitment,
            buyer_sig,
            seller_sig,
        } => KernelOp::Commit {
            commitment,
            buyer_sig: seller_sig,
            seller_sig: buyer_sig,
        },
        KernelOp::AttestAsSeller {
            target,
            clause_id,
            stage,
            content_ref,
            proof,
            ..
        } => {
            // Signed by the buyer, over the seller's digest.
            let KernelOp::AttestAsBuyer { buyer_sig, .. } = ops[2].clone() else {
                unreachable!()
            };
            KernelOp::AttestAsSeller {
                target,
                clause_id,
                stage,
                content_ref,
                seller_sig: buyer_sig,
                proof,
            }
        }
        KernelOp::AttestAsBuyer {
            target,
            clause_id,
            stage,
            content_ref,
            proof,
            ..
        } => {
            let KernelOp::AttestAsSeller { seller_sig, .. } = ops[1].clone() else {
                unreachable!()
            };
            KernelOp::AttestAsBuyer {
                target,
                clause_id,
                stage,
                content_ref,
                buyer_sig: seller_sig,
                proof,
            }
        }
        other => panic!("no signed kind {other:?}"),
    };
    let guest = |op: &KernelOp| {
        let mut state = KernelState::new();
        let mut run = vec![];
        if !matches!(op, KernelOp::Commit { .. }) {
            run.push(ops[0].clone());
        }
        run.push(op.clone());
        apply_operations(&mut state, CHAIN_ID, CORE, 1000, &run).map(|_| ())
    };
    let pool = mempool();
    let mut refusals = Vec::new();
    for op in [&ops[0], &ops[1], &ops[2]] {
        assert!(pool.pre_check(op).is_ok(), "the door admits {op:?}");
        assert!(guest(op).is_ok(), "the guest applies {op:?}");
        let forged = swap_sigs(op);
        let door = pool
            .pre_check(&forged)
            .expect_err("the door refuses the forged signer");
        let rules = guest(&forged).expect_err("the guest refuses the forged signer");
        assert!(
            door.contains(&format!("{rules:?}")),
            "the door names the guest's error {rules:?}: {door}"
        );
        refusals.push(format!("{rules:?}"));
    }
    assert_eq!(
        refusals,
        ["InvalidBuyerSignature", "NotAuthorized", "NotAuthorized"],
        "each gate's own refusal"
    );
}

#[tokio::test]
async fn mempool_accepts_valid_commit() {
    let ops = canonical_ops();
    assert!(mempool().submit(ops[0].clone()).await.is_ok());
}

#[tokio::test]
async fn mempool_rejects_bad_buyer_sig() {
    let mut ops = canonical_ops();
    if let KernelOp::Commit { buyer_sig, .. } = &mut ops[0] {
        buyer_sig.r = B256::repeat_byte(0x99);
    }
    let err = mempool()
        .submit(ops[0].clone())
        .await
        .unwrap_err()
        .to_string();
    // A signature that recovers no signer at all: the guest's error for it
    // (`recover_signer`) names no party.
    assert!(err.contains("InvalidSignature"), "{err}");
}

#[tokio::test]
async fn mempool_rejects_bad_seller_sig() {
    let mut ops = canonical_ops();
    if let KernelOp::Commit { seller_sig, .. } = &mut ops[0] {
        seller_sig.s = B256::repeat_byte(0x77);
    }
    let err = mempool()
        .submit(ops[0].clone())
        .await
        .unwrap_err()
        .to_string();
    assert!(err.contains("InvalidSellerSignature"), "{err}");
}

#[tokio::test]
async fn mempool_rejects_wrong_chain_id() {
    // A mempool bound to a different chain derives a different domain
    // separator — every signature fails to recover its declared party.
    // The buyer's signature is checked first, and over another domain it
    // recovers some other address.
    let wrong_chain = Mempool::new(999, CORE);
    let ops = canonical_ops();
    let err = wrong_chain
        .submit(ops[0].clone())
        .await
        .unwrap_err()
        .to_string();
    assert!(err.contains("InvalidBuyerSignature"), "{err}");
}

#[tokio::test]
async fn mempool_accepts_resolve() {
    let ops = canonical_ops();
    assert!(mempool().submit(ops[3].clone()).await.is_ok());
}

#[tokio::test]
async fn mempool_drain_returns_all_and_empties() {
    let mp = mempool();
    let ops = canonical_ops();
    mp.submit(ops[0].clone()).await.unwrap();
    mp.submit(ops[3].clone()).await.unwrap();
    let drained = mp.drain().await;
    assert_eq!(drained.len(), 2);
    assert_eq!(mp.len().await, 0);
}

#[tokio::test]
async fn mempool_sequential_ids() {
    let mp = mempool();
    let ops = canonical_ops();
    let a = mp.submit(ops[0].clone()).await.unwrap();
    let b = mp.submit(ops[3].clone()).await.unwrap();
    assert_eq!(b.id, a.id + 1);
}

/// A drained batch put back after a transient failure goes back ahead of
/// what arrived meanwhile, in its own order.
#[tokio::test]
async fn mempool_requeue_preserves_order() {
    let mp = mempool();
    let ops = canonical_ops();
    let first = mp.submit(ops[0].clone()).await.unwrap().id;
    let second = mp.submit(ops[1].clone()).await.unwrap().id;
    let drained = mp.drain().await;
    let later = mp.submit(ops[2].clone()).await.unwrap().id;
    assert!(
        mp.requeue(drained).await.is_empty(),
        "nothing is dead-lettered"
    );
    let again: Vec<u64> = mp.drain().await.iter().map(|p| p.id).collect();
    assert_eq!(again, vec![first, second, later]);
}

// ── Mempool: the mirror's witness gate runs at the door ───────────

#[tokio::test]
async fn mempool_accepts_attest_with_valid_witness() {
    let ops = canonical_ops();
    assert!(
        mempool().submit(ops[1].clone()).await.is_ok(),
        "seller attest"
    );
    assert!(
        mempool().submit(ops[2].clone()).await.is_ok(),
        "buyer attest"
    );
}

#[tokio::test]
async fn mempool_refuses_a_seller_attestation_not_signed_by_the_targets_seller() {
    // A wallet other than the target's seller signs a seller attestation
    // against the canonical order, whose seller is SELLER1: the order's own
    // buyer, or a stranger. Recovery succeeds, but the recovered address is
    // not `target.seller`. Admission is stateless: it reads no other order,
    // and refuses any signer but `target.seller` at the door.
    let ops = canonical_ops();
    let (target, clause_id, stage, content_ref, proof) = match &ops[1] {
        KernelOp::AttestAsSeller {
            target,
            clause_id,
            stage,
            content_ref,
            proof,
            ..
        } => (
            target.clone(),
            *clause_id,
            *stage,
            *content_ref,
            proof.clone(),
        ),
        other => panic!("expected AttestAsSeller, got {other:?}"),
    };
    let domain = domain_separator(CHAIN_ID, CORE);
    let (target_order_hash, _) = figaro_kernel::kernel::derive_commitment_ids(&domain, &target);
    let struct_hash =
        attest_seller_struct_hash(&target_order_hash, &clause_id, stage, &content_ref);
    for signer in [BUYER_KEY, 0x5E12] {
        let sig = sign_digest(
            &make_signing_key(signer),
            &typed_data_hash(&domain, &struct_hash),
        );
        let err = mempool()
            .submit(KernelOp::AttestAsSeller {
                target: target.clone(),
                clause_id,
                stage,
                content_ref,
                seller_sig: sig,
                proof: proof.clone(),
            })
            .await
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("NotAuthorized") && err.contains("the target's Seller"),
            "signer {signer:#x}: {err}"
        );
    }
}

// ── State mirror ──────────────────────────────────────────────────

/// The empty state's root is the state tree's over no entries, zero — the
/// root `FigaroBatchVerifier.genesisRoot()` starts every verifier on.
#[tokio::test]
async fn state_mirror_genesis_root_is_the_empty_trees() {
    let a = StateMirror::genesis().state_root().await;
    assert_eq!(a, B256::ZERO);
    assert_eq!(a, KernelState::new().compute_root());
}

/// A mirror advanced past the canonical batch keeps its state through a
/// snapshot: the mirror rebuilt from it has the batch's committed root.
#[tokio::test]
async fn state_mirror_snapshot_roundtrip() {
    let mirror = StateMirror::genesis();
    let input = build_canonical_batch_input();
    let (pv, _pos, _events, post) = apply_batch_with_state(&input).unwrap();
    mirror.advance(post).await;
    let rebuilt = StateMirror::from_snapshot(mirror.snapshot().await);
    assert_eq!(rebuilt.state_root().await, pv.new_state_root);
    assert_ne!(pv.new_state_root, B256::ZERO, "a state with entries");
}

#[tokio::test]
async fn state_mirror_advance_reaches_the_batch_s_root() {
    let mirror = StateMirror::genesis();
    let input = build_canonical_batch_input();
    let (pv, _pos, _events, post) = apply_batch_with_state(&input).unwrap();
    mirror.advance(post).await;
    assert_eq!(mirror.state_root().await, pv.new_state_root);
}

fn pend(ops: Vec<KernelOp>) -> Vec<PendingOp> {
    ops.into_iter()
        .enumerate()
        .map(|(i, op)| PendingOp {
            id: i as u64 + 1,
            key: B256::with_last_byte(i as u8 + 1),
            op,
            deferred_since: None,
            behind: Vec::new(),
        })
        .collect()
}

#[test]
fn filter_keeps_all_valid_ops() {
    let ops = canonical_ops();
    let (valid, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &empty_snapshot(), pend(ops));
    assert_eq!(valid.len(), 4);
    assert!(poison.is_empty());
}

#[test]
fn filter_quarantines_a_poison_op() {
    let mut ops = canonical_ops();
    // Without the commit, nothing downstream can ever apply.
    ops.remove(0);
    let (valid, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &empty_snapshot(), pend(ops));
    assert!(valid.is_empty());
    assert_eq!(poison.len(), 3);
}

#[test]
fn filter_reorders_to_satisfy_dependencies() {
    // Submit the attest BEFORE the commit it depends on — the fixpoint
    // filter must find the working order (commit first, then attest).
    let ops = canonical_ops();
    let shuffled = vec![ops[1].clone(), ops[0].clone()];
    let (valid, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &empty_snapshot(), pend(shuffled));
    assert_eq!(valid.len(), 2, "poison: {poison:?}");
    assert!(poison.is_empty());
    assert!(matches!(valid[0].op, KernelOp::Commit { .. }));
    assert!(matches!(valid[1].op, KernelOp::AttestAsSeller { .. }));
}

#[test]
fn filter_resolve_closes_the_evidence_window_for_late_attests() {
    // A same-drain resolve is applied as soon as its commit lands; any
    // attestation still waiting is then poisoned by OrderAlreadyResolved. This
    // mirrors protocol semantics — buyer dominance closes the evidence
    // window at resolution — so the greedy fixpoint's behavior is the
    // correct one, and the dropped attests are dead-lettered, never
    // silently batched after the fact.
    let mut ops = canonical_ops();
    ops.reverse(); // [Resolve, AttestAsBuyer, AttestAsSeller, Commit]
    let (valid, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &empty_snapshot(), pend(ops));
    assert_eq!(valid.len(), 2, "commit + resolve are both valid");
    assert_eq!(poison.len(), 2, "both attests are dead-lettered");
    assert!(
        poison
            .iter()
            .all(|(_, reason)| reason.contains("OrderAlreadyResolved")),
        "{poison:?}"
    );
}

// ── Assembler: the three crafted streams an auditor would try ─────
//
// A relay is transport; the mirror of FigaroCore inside the filter is the
// authority. Each stream below aims at a bond or a payout and is
// dead-lettered by the mirror's own gate, with the reason named, so the
// batch it would have poisoned still forms from the honest ops.

/// The canonical root commitment, and a second order on the same process
/// (same buyer, same seller, cumulative value carried forward), with the
/// buyer's resolve signature over the process holding both (the second
/// order's expected cumulative value) — the two-order fixture the
/// omitted-payout stream needs.
fn two_order_process() -> (KernelOp, KernelOp, Commitment, Commitment, B256, Signature) {
    let ops = canonical_ops();
    let root_op = ops[0].clone();
    let root = match &root_op {
        KernelOp::Commit { commitment, .. } => commitment.clone(),
        other => panic!("canonical ops[0] is the commit, got {other:?}"),
    };
    let domain = domain_separator(CHAIN_ID, CORE);
    let (_, process_id) = derive_commitment_ids(&domain, &root);

    let buyer_key = make_signing_key(BUYER_KEY);
    let seller_key = make_signing_key(SELLER1_KEY);
    let payment = alloy_primitives::U256::from(7u64);
    let sub = Commitment {
        process_id,
        buyer: root.buyer,
        seller: root.seller,
        token: root.token,
        payment,
        running_total: root.payment + payment,
        checkout_hash: root.checkout_hash,
        salt: root.salt + alloy_primitives::U256::from(1u64),
        commit_deadline: root.commit_deadline,
    };
    let sub_op = KernelOp::Commit {
        commitment: sub.clone(),
        buyer_sig: sign_commitment(&sub, &domain, &buyer_key),
        seller_sig: sign_commitment(&sub, &domain, &seller_key),
    };
    let resolve_digest = typed_data_hash(
        &domain,
        &resolve_struct_hash(&process_id, &sub.running_total),
    );
    let resolve_sig = sign_digest(&buyer_key, &resolve_digest);
    (root_op, sub_op, root, sub, process_id, resolve_sig)
}

#[test]
fn filter_dead_letters_a_second_commit_of_the_same_bond() {
    // The same root commitment twice in one batch, under two pending keys
    // (the mempool's dedup is by key; the assembler must not rely on it).
    // A root's process id IS its digest, so the mirror refuses the second
    // as a process that already exists — one bond, deposited once.
    let ops = canonical_ops();
    let twice = vec![ops[0].clone(), ops[0].clone()];
    let (valid, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &empty_snapshot(), pend(twice));
    assert_eq!(valid.len(), 1, "one commit forms the batch");
    assert_eq!(poison.len(), 1, "the second is dead-lettered");
    assert!(
        poison[0].1.contains("ProcessAlreadyExists"),
        "{}",
        poison[0].1
    );
}

#[tokio::test]
async fn filter_dead_letters_a_bond_already_committed_in_an_earlier_batch() {
    // Batch 1 lands the commit; the same commit offered again against the
    // advanced state root is refused by the same gate — no second deposit
    // across batches either.
    let ops = canonical_ops();
    let mirror = StateMirror::genesis();
    let batch1 = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        vec![ops[0].clone()],
        mirror.snapshot().await,
        UsageContext::default(),
    );
    let (_, _, _, post1) = apply_batch_with_state(&batch1).unwrap();
    mirror.advance(post1).await;

    let (valid, poison) = assembler::filter_applicable_ops(
        CHAIN_ID,
        CORE,
        1001,
        &mirror.snapshot().await,
        pend(vec![ops[0].clone()]),
    );
    assert!(valid.is_empty(), "nothing to batch");
    assert_eq!(poison.len(), 1);
    assert!(
        poison[0].1.contains("ProcessAlreadyExists"),
        "{}",
        poison[0].1
    );
}

#[test]
fn filter_dead_letters_a_resolve_that_omits_an_order() {
    // Two orders on the process; a resolve listing only the root would pay
    // one seller and leave the other's bond locked. The mirror counts the
    // list against activeOrderCount — IncompleteOrderList — and the full
    // list resolves.
    let (root_op, sub_op, root, sub, process_id, resolve_sig) = two_order_process();

    let short = KernelOp::Resolve {
        process_id,
        running_total: sub.running_total,
        commitments: vec![root.clone()],
        buyer_sig: resolve_sig.clone(),
    };
    let (valid, poison) = assembler::filter_applicable_ops(
        CHAIN_ID,
        CORE,
        1000,
        &empty_snapshot(),
        pend(vec![root_op.clone(), sub_op.clone(), short]),
    );
    assert_eq!(valid.len(), 2, "both commits form the batch: {poison:?}");
    assert_eq!(poison.len(), 1, "the short resolve is dead-lettered");
    assert!(
        poison[0].1.contains("IncompleteOrderList"),
        "{}",
        poison[0].1
    );

    let full = KernelOp::Resolve {
        process_id,
        running_total: sub.running_total,
        commitments: vec![root.clone(), sub.clone()],
        buyer_sig: resolve_sig,
    };
    let (valid, poison) = assembler::filter_applicable_ops(
        CHAIN_ID,
        CORE,
        1000,
        &empty_snapshot(),
        pend(vec![root_op, sub_op, full]),
    );
    assert!(poison.is_empty(), "{poison:?}");
    assert_eq!(valid.len(), 3);

    // And the resolved batch pays both orders: 2×cumulative + payment each.
    let ops: Vec<_> = valid.iter().map(|p| p.op.clone()).collect();
    let batch = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        ops,
        empty_snapshot(),
        UsageContext::default(),
    );
    let (_, positions, _, _) = apply_batch_with_state(&batch).unwrap();
    let seller = positions
        .iter()
        .find(|p| p.user == root.seller)
        .expect("seller leg");
    // The root: 2 × 100 ether + 100 ether; the second order: 2 × (100 ether
    // + 7) + 7. One seller holds both: 500 ether and 21 wei.
    assert_eq!(
        seller.payout,
        "500000000000000000021"
            .parse::<alloy_primitives::U256>()
            .unwrap(),
        "every order paid"
    );
}

#[tokio::test]
async fn filter_dead_letters_a_resolve_of_an_already_resolved_process() {
    // A resolve replayed inside the batch that resolved it, and again in a
    // later batch against the advanced root: the process has no active
    // orders, so the mirror refuses — a bond is paid out once.
    let ops = canonical_ops();
    let resolve = ops[3].clone();
    assert!(matches!(resolve, KernelOp::Resolve { .. }));

    let mut replayed = ops.clone();
    replayed.push(resolve.clone());
    let (valid, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &empty_snapshot(), pend(replayed));
    assert_eq!(
        valid.len(),
        4,
        "the canonical four form the batch: {poison:?}"
    );
    assert_eq!(poison.len(), 1);
    assert!(poison[0].1.contains("NoActiveOrders"), "{}", poison[0].1);

    let mirror = StateMirror::genesis();
    let batch1 = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        ops,
        mirror.snapshot().await,
        UsageContext::default(),
    );
    let (_, _, _, post1) = apply_batch_with_state(&batch1).unwrap();
    mirror.advance(post1).await;

    let (valid, poison) = assembler::filter_applicable_ops(
        CHAIN_ID,
        CORE,
        1001,
        &mirror.snapshot().await,
        pend(vec![resolve]),
    );
    assert!(valid.is_empty());
    assert_eq!(poison.len(), 1);
    assert!(poison[0].1.contains("NoActiveOrders"), "{}", poison[0].1);
}

#[test]
fn claim_filter_quarantines_a_poison_claim_without_dropping_the_valid_one() {
    // The batch resolves the order (canonical ops) and carries a valid claim
    // for it. A crafted poison claim — the same order (so it clears the
    // pre-filter's chain reads) with a provenance whose proof is garbage —
    // would abort the WHOLE guest proof and dead-letter the batch, discarding
    // the valid claim and every co-batched trade. The claim filter must
    // isolate it: keep the valid claim, drop only the poison.
    let input = build_canonical_batch_input();
    let valid = input.usage_claims[0].clone();
    let poison = UsageClaim {
        provenance: Some(UsageProvenance {
            agreement_hash: B256::repeat_byte(0xa1),
            process_design_hash: B256::repeat_byte(0xa2),
            inclusion_proof: vec![B256::repeat_byte(0xab)], // fails the merkle check
        }),
        ..valid.clone()
    };

    let (kept, dropped) = assembler::filter_applicable_claims(
        CHAIN_ID,
        CORE,
        1000,
        &empty_snapshot(),
        &input.operations,
        vec![valid, poison],
    );
    assert_eq!(kept.len(), 1, "the valid claim survives: {dropped:?}");
    assert_eq!(dropped.len(), 1, "the poison claim is quarantined");
    assert!(
        dropped[0].1.contains("UsageInvalidInclusionProof"),
        "poison reason: {}",
        dropped[0].1
    );
}

#[test]
fn claim_filter_drops_an_intra_batch_duplicate() {
    // The guest gives each (process, seller) one use per batch, so
    // a second claim of one the batch already carries would add stream bytes
    // and no use. The filter drops it individually.
    let input = build_canonical_batch_input();
    let claim = input.usage_claims[0].clone();
    let (kept, dropped) = assembler::filter_applicable_claims(
        CHAIN_ID,
        CORE,
        1000,
        &empty_snapshot(),
        &input.operations,
        vec![claim.clone(), claim],
    );
    assert_eq!(
        kept.len(),
        1,
        "the seller's use is carried once: {dropped:?}"
    );
    assert_eq!(dropped.len(), 1);
    assert!(
        dropped[0].1.contains("already carries"),
        "duplicate reason: {}",
        dropped[0].1
    );
}

#[test]
fn claim_filter_keeps_one_claim_per_seller_of_one_process() {
    // The guest gives each seller of a process one use, so two claims of
    // the same process by two different sellers are both kept, in the order
    // given. A third claim repeating the first seller's is a duplicate and is
    // dropped with the duplicate reason.
    let input = build_canonical_batch_input();
    let first = input.usage_claims[0].clone();
    let root_op = input.operations[0].clone();
    let root = first.order.clone();
    let domain = domain();
    let (_, process_id) = derive_commitment_ids(&domain, &root);

    // A second order of the process, under the same agreement, with a
    // second seller.
    let buyer_key = make_signing_key(BUYER_KEY);
    let seller2_key = make_signing_key(0x5E22);
    let unsigned = Commitment {
        process_id,
        seller: Address::ZERO,
        payment: alloy_primitives::U256::from(7u64),
        running_total: root.running_total + alloy_primitives::U256::from(7u64),
        salt: root.salt + alloy_primitives::U256::from(1u64),
        ..root.clone()
    };
    // The second seller's address, as the Core recovers it from a signature.
    let probe = B256::repeat_byte(0x22);
    let seller2 = recover_signer(&probe, &sign_digest(&seller2_key, &probe)).unwrap();
    assert_ne!(seller2, root.seller, "the two orders have two sellers");
    let second_order = Commitment {
        seller: seller2,
        ..unsigned
    };
    let second_op = KernelOp::Commit {
        commitment: second_order.clone(),
        buyer_sig: sign_commitment(&second_order, &domain, &buyer_key),
        seller_sig: sign_commitment(&second_order, &domain, &seller2_key),
    };
    let resolve = KernelOp::Resolve {
        process_id,
        running_total: second_order.running_total,
        commitments: vec![root.clone(), second_order.clone()],
        buyer_sig: sign_digest(
            &buyer_key,
            &typed_data_hash(
                &domain,
                &resolve_struct_hash(&process_id, &second_order.running_total),
            ),
        ),
    };
    let ops = vec![root_op, second_op, resolve];
    let (valid, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &empty_snapshot(), pend(ops));
    assert!(poison.is_empty(), "the process resolves: {poison:?}");
    let ops: Vec<KernelOp> = valid.into_iter().map(|p| p.op).collect();

    // The second order, naming no process design either.
    let second = UsageClaim {
        order: second_order,
        ..first.clone()
    };
    let (kept, dropped) = assembler::filter_applicable_claims(
        CHAIN_ID,
        CORE,
        1000,
        &empty_snapshot(),
        &ops,
        vec![first.clone(), second.clone(), first.clone()],
    );
    let as_json = |c: &UsageClaim| serde_json::to_value(c).unwrap();
    assert_eq!(
        kept.iter().map(as_json).collect::<Vec<_>>(),
        vec![as_json(&first), as_json(&second)],
        "each seller's claim is kept, in order: {dropped:?}"
    );
    assert_eq!(dropped.len(), 1, "the repeat of the first seller's claim");
    assert_eq!(as_json(&dropped[0].0), as_json(&first));
    assert!(
        dropped[0].1.contains("already carries"),
        "duplicate reason: {}",
        dropped[0].1
    );
}

// ── HTTP API ──────────────────────────────────────────────────────

fn test_app_state() -> AppState {
    AppState {
        mempool: mempool(),
        state_mirror: StateMirror::genesis(),
        batch_count: std::sync::Arc::new(tokio::sync::RwLock::new(0)),
        failures: figaro_sequencer::api::FailureLog::default(),
        funding: None,
        identity: TEST_IDENTITY,
    }
}

/// The identity a test relay serves: its chain, the verifier it was started
/// with and the guest fingerprint it proves with.
const TEST_IDENTITY: api::RelayIdentity = api::RelayIdentity {
    chain_id: CHAIN_ID,
    batch_verifier: CORE,
    program_vkey: B256::repeat_byte(0x5a),
    browser_submit_origins: Vec::new(),
};

// ── The page origins a relay's operator lets submit from a browser ─

const PAGE: &str = "http://localhost:3100";

fn preflight(uri: &str, origin: &str) -> Request<Body> {
    Request::builder()
        .method("OPTIONS")
        .uri(uri)
        .header("origin", origin)
        .header("access-control-request-method", "POST")
        .header("access-control-request-headers", "content-type")
        .body(Body::empty())
        .unwrap()
}

fn app_allowing(origins: &[&str]) -> axum::Router {
    let mut state = test_app_state();
    state.identity.browser_submit_origins = origins.iter().map(|o| o.to_string()).collect();
    api::router(state, ApiConfig::default())
}

#[tokio::test]
async fn with_no_origin_listed_a_submission_preflight_gets_no_cross_origin_answer() {
    let app = app_allowing(&[]);
    for uri in ["/submit", "/submit-usage"] {
        let response = app.clone().oneshot(preflight(uri, PAGE)).await.unwrap();
        assert!(
            response
                .headers()
                .get("access-control-allow-origin")
                .is_none(),
            "{uri}: no origin is named, so no page is answered"
        );
        assert_ne!(
            response.status(),
            StatusCode::OK,
            "{uri}: the preflight is not answered"
        );
    }
}

#[tokio::test]
async fn a_listed_origin_gets_the_submission_preflight_and_its_own_origin_back() {
    let app = app_allowing(&[PAGE]);
    for uri in ["/submit", "/submit-usage"] {
        let response = app.clone().oneshot(preflight(uri, PAGE)).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        assert_eq!(
            response.headers()["access-control-allow-origin"],
            PAGE,
            "{uri}"
        );
        let methods = response.headers()["access-control-allow-methods"]
            .to_str()
            .unwrap()
            .to_ascii_uppercase();
        assert!(methods.contains("POST"), "{uri}: {methods}");
        let vary = response
            .headers()
            .get_all("vary")
            .iter()
            .map(|v| v.to_str().unwrap().to_ascii_lowercase())
            .collect::<Vec<_>>()
            .join(",");
        assert!(
            vary.contains("origin"),
            "{uri}: the answer varies by origin: {vary}"
        );
    }
    // The submission itself carries the origin back, and the door's checks are unchanged.
    let req = Request::builder()
        .method("POST")
        .uri("/submit")
        .header("origin", PAGE)
        .header("content-type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&serde_json::json!({ "operation": canonical_ops()[0] })).unwrap(),
        ))
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["access-control-allow-origin"], PAGE);
}

#[tokio::test]
async fn an_unlisted_origin_gets_no_cross_origin_answer() {
    let app = app_allowing(&[PAGE]);
    let response = app
        .oneshot(preflight("/submit", "http://elsewhere.test"))
        .await
        .unwrap();
    assert!(response
        .headers()
        .get("access-control-allow-origin")
        .is_none());
}

#[tokio::test]
async fn status_names_the_origins_that_may_submit_from_a_browser() {
    let response = app_allowing(&[PAGE])
        .oneshot(
            Request::builder()
                .uri("/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["browser_submit_origins"], serde_json::json!([PAGE]));
}

#[test]
fn the_origin_setting_takes_exact_origins_and_refuses_a_wildcard_or_a_malformed_entry() {
    assert_eq!(api::parse_browser_submit_origins(None), Ok(vec![]));
    assert_eq!(api::parse_browser_submit_origins(Some("")), Ok(vec![]));
    assert_eq!(api::parse_browser_submit_origins(Some("  ")), Ok(vec![]));
    assert_eq!(
        api::parse_browser_submit_origins(Some("http://localhost:3100, https://app.example")),
        Ok(vec![
            "http://localhost:3100".to_string(),
            "https://app.example".to_string()
        ])
    );
    for bad in [
        "*",
        "https://*.example",
        "http://localhost:3100/",
        "https://app.example/path",
        "app.example",
        "ftp://app.example",
        "https://",
        "http://localhost:3100,,https://app.example",
        "https://App.example",
    ] {
        let refused = api::parse_browser_submit_origins(Some(bad));
        assert!(refused.is_err(), "{bad} must be refused");
        assert!(
            refused.unwrap_err().contains("BROWSER_SUBMIT_ORIGINS"),
            "{bad}: the refusal names the setting"
        );
    }
}

#[tokio::test]
async fn status_reports_the_verifier_and_the_key_the_relay_was_started_with() {
    let app = api::router(test_app_state(), ApiConfig::default());
    let req = Request::builder()
        .uri("/status")
        .body(Body::empty())
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["wire_format_version"], api::WIRE_FORMAT_VERSION);
    assert_eq!(json["chain_id"], CHAIN_ID);
    assert_eq!(json["batch_verifier"], format!("{CORE:#x}"));
    assert_eq!(
        json["program_vkey"],
        format!("{:?}", B256::repeat_byte(0x5a))
    );
}

// ── The reason the relay dropped one operation, by its id ─────────────────────

/// A party reads the reason the relay dropped its own operation: `/status` serves each
/// dropped operation by the id `/submit` answered, with its own reason.
#[tokio::test]
async fn status_serves_each_dropped_operation_by_its_id_with_its_reason() {
    let state = test_app_state();
    let failures = state.failures.clone();
    let app = api::router(state, ApiConfig::default());
    failures
        .record(&[4], "dropped at batch formation: a shortfall".into())
        .await;
    failures
        .record(&[9], "prove failed: divergence".into())
        .await;
    let (status, json) = answer(
        &app,
        Request::builder()
            .uri("/status")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json["dead_lettered_ops"], 2);
    assert_eq!(
        json["dropped_ops"],
        serde_json::json!([
            { "id": 4, "reason": "dropped at batch formation: a shortfall" },
            { "id": 9, "reason": "prove failed: divergence" },
        ])
    );
}

// ── The published wire format, from the relay's own answers ──────
//
// The SDK publishes the relay's HTTP interface as a JSON Schema
// (`sdk/src/agent/relay-wire.schema.json`), and its conformance test checks
// these bodies against it and parses them with `SequencerClient`. They are
// the router's own answers here, so a change to a route's shape fails this
// test until the fixtures, and so the SDK's conformance test, move with it. Run with
// `UPDATE_RELAY_WIRE_FIXTURES=1` to write them again.

fn relay_wire_fixtures_dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../sdk/tests/fixtures/relay-wire")
}

async fn answer(app: &axum::Router, req: Request<Body>) -> (StatusCode, serde_json::Value) {
    let response = app.clone().oneshot(req).await.unwrap();
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

fn json_post(uri: &str, body: &serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(body).unwrap()))
        .unwrap()
}

#[tokio::test]
async fn relay_wire_fixtures_are_the_relays_own_answers() {
    let app = api::router(test_app_state(), ApiConfig::default());
    let ops = canonical_ops();
    let mut produced: Vec<(String, serde_json::Value)> = Vec::new();

    // Every operation kind the relay admits, as the relay itself writes it.
    for (i, op) in ops.iter().enumerate() {
        produced.push((
            format!("submit-request-{i}.json"),
            serde_json::json!({ "operation": op }),
        ));
    }
    let (status, submitted) = answer(
        &app,
        json_post("/submit", &serde_json::json!({ "operation": ops[0] })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{submitted}");
    produced.push(("submit-response.json".into(), submitted));

    let (status, refused) = answer(
        &app,
        json_post("/submit", &serde_json::json!({ "operation": "none" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    produced.push(("error-response.json".into(), refused));

    let (status, status_body) = answer(
        &app,
        Request::builder()
            .uri("/status")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    produced.push(("status-response.json".into(), status_body));

    let (status, health) = answer(
        &app,
        Request::builder()
            .uri("/health")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    produced.push(("health-response.json".into(), health));

    let dir = relay_wire_fixtures_dir();
    let update = std::env::var("UPDATE_RELAY_WIRE_FIXTURES").as_deref() == Ok("1");
    // A run that rewrites the fixtures compares the relay with itself, so CI
    // never takes it: the SDK's conformance test reads what is committed.
    assert!(
        !(update && std::env::var_os("CI").is_some()),
        "UPDATE_RELAY_WIRE_FIXTURES=1 under CI would compare the relay with itself"
    );
    if update {
        std::fs::create_dir_all(&dir).unwrap();
    }
    for (name, value) in produced {
        let path = dir.join(&name);
        if update {
            std::fs::write(
                &path,
                format!("{}\n", serde_json::to_string_pretty(&value).unwrap()),
            )
            .unwrap();
        }
        let kept: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| {
                panic!(
                    "{}: {e}; run with UPDATE_RELAY_WIRE_FIXTURES=1",
                    path.display()
                )
            }))
            .unwrap();
        assert_eq!(kept, value, "{name} is not the relay's answer; run with UPDATE_RELAY_WIRE_FIXTURES=1 and check the published format");
    }
}

/// A request stamped with a client address, as the server's connect info
/// would stamp it.
fn from_ip(mut req: Request<Body>, ip: [u8; 4]) -> Request<Body> {
    req.extensions_mut()
        .insert(axum::extract::ConnectInfo(std::net::SocketAddr::from((
            ip, 40000,
        ))));
    req
}

fn submit_request(op: &KernelOp) -> Request<Body> {
    let body = serde_json::json!({ "operation": op });
    Request::builder()
        .method("POST")
        .uri("/submit")
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(&body).unwrap()))
        .unwrap()
}

#[tokio::test]
async fn api_submit_rate_limits_per_client_address() {
    // Two submissions a minute per address: the third from one address is
    // refused with a structured 429 while another address is still served.
    let app = api::router(
        test_app_state(),
        ApiConfig {
            submits_per_minute_per_ip: 2,
            ..ApiConfig::default()
        },
    );
    let ops = canonical_ops();
    for _ in 0..2 {
        let res = app
            .clone()
            .oneshot(from_ip(submit_request(&ops[0]), [10, 0, 0, 1]))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }
    let res = app
        .clone()
        .oneshot(from_ip(submit_request(&ops[0]), [10, 0, 0, 1]))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::TOO_MANY_REQUESTS);
    let body = axum::body::to_bytes(res.into_body(), 4096).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(
        json["error"].as_str().unwrap().contains("rate limit"),
        "{json}"
    );

    let res = app
        .oneshot(from_ip(submit_request(&ops[3]), [10, 0, 0, 2]))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK, "another address is served");
}

#[tokio::test]
async fn api_submissions_drain_in_arrival_order_across_clients() {
    // Batch order is arrival order: two clients interleave and the mempool
    // drains exactly in the order the submissions landed, ids sequential —
    // no client can move ahead of another by anything but arriving first.
    let state = test_app_state();
    let app = api::router(state.clone(), ApiConfig::default());
    let ops = canonical_ops();
    let arrivals = [
        (&ops[0], [10, 0, 0, 1]),
        (&ops[3], [10, 0, 0, 2]),
        (&ops[1], [10, 0, 0, 1]),
        (&ops[2], [10, 0, 0, 2]),
    ];
    let mut ids = Vec::new();
    for (op, ip) in arrivals {
        let res = app
            .clone()
            .oneshot(from_ip(submit_request(op), ip))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = axum::body::to_bytes(res.into_body(), 4096).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        ids.push(json["id"].as_u64().unwrap());
    }
    assert_eq!(ids, vec![1, 2, 3, 4], "ids are arrival order");
    let drained = state.mempool.drain().await;
    let drained_ids: Vec<u64> = drained.iter().map(|p| p.id).collect();
    assert_eq!(drained_ids, ids, "the batch takes them in arrival order");
    assert!(
        matches!(drained[1].op, KernelOp::Resolve { .. }),
        "the second arrival was the other client's resolve"
    );
}

#[tokio::test]
async fn mempool_requeue_dead_letters_after_the_cap() {
    // A transiently failed op is re-queued, up to the cap; past it the op is
    // returned for dead-lettering with a reason, and a fresh admission of
    // the same key starts the count over.
    // The relay's own cap: `Mempool::new` is what `main` builds.
    use figaro_sequencer::mempool::DEFAULT_MAX_REQUEUES;
    let mp = Mempool::new(CHAIN_ID, CORE);
    let ops = canonical_ops();
    mp.submit(ops[0].clone()).await.unwrap();

    for k in 1..=DEFAULT_MAX_REQUEUES {
        let drained = mp.drain().await;
        assert!(mp.requeue(drained).await.is_empty(), "re-queue {k}");
    }
    let drained = mp.drain().await;
    let dropped = mp.requeue(drained).await;
    assert_eq!(dropped.len(), 1, "the one past the cap is dead-lettered");
    assert!(
        dropped[0]
            .1
            .contains(&format!("re-queued {DEFAULT_MAX_REQUEUES} times")),
        "{}",
        dropped[0].1
    );
    assert_eq!(mp.len().await, 0, "and not queued");

    mp.submit(ops[0].clone()).await.unwrap();
    let drained = mp.drain().await;
    assert!(
        mp.requeue(drained).await.is_empty(),
        "a fresh admission starts the count over"
    );
}

#[tokio::test]
async fn api_status_returns_json() {
    let app = api::router(test_app_state(), ApiConfig::default());
    let req = Request::builder()
        .uri("/status")
        .body(Body::empty())
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(json["state_root"].is_string());
    assert_eq!(json["pending_ops"], 0);
    assert_eq!(json["batches_settled"], 0);
}

#[tokio::test]
async fn api_submit_valid_op_and_status_reflects_it() {
    let state = test_app_state();
    let app = api::router(state.clone(), ApiConfig::default());

    let op = &canonical_ops()[0];
    let body = serde_json::json!({ "operation": op });
    let req = Request::builder()
        .method("POST")
        .uri("/submit")
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(&body).unwrap()))
        .unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let req = Request::builder()
        .uri("/status")
        .body(Body::empty())
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["pending_ops"], 1);
}

#[tokio::test]
async fn api_submit_invalid_sig_returns_400() {
    let app = api::router(test_app_state(), ApiConfig::default());
    let mut ops = canonical_ops();
    if let KernelOp::Commit { buyer_sig, .. } = &mut ops[0] {
        buyer_sig.r = B256::ZERO;
    }
    let body = serde_json::json!({ "operation": ops[0] });
    let req = Request::builder()
        .method("POST")
        .uri("/submit")
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(&body).unwrap()))
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

// ── End-to-end: mempool → assemble → mirror → advance ─────────────

#[tokio::test]
async fn pipeline_mempool_to_kernel() {
    let mp = mempool();
    for op in canonical_ops() {
        mp.submit(op).await.unwrap();
    }
    let pending = mp.drain().await;
    let mirror = StateMirror::genesis();
    let prev = mirror.snapshot().await;

    let (valid, poison) = assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &prev, pending);
    assert!(poison.is_empty());

    let ops: Vec<_> = valid.iter().map(|p| p.op.clone()).collect();
    let batch = assembler::assemble_batch(CHAIN_ID, CORE, 1000, ops, prev, UsageContext::default());
    let (pv, positions, events, post) = apply_batch_with_state(&batch).unwrap();

    assert_ne!(pv.prev_state_root, pv.new_state_root);
    assert_eq!(events.attestations.len(), 2);
    assert!(!positions.is_empty());

    mirror.advance(post).await;
    assert_eq!(mirror.state_root().await, pv.new_state_root);
}

/// The relay's own proving path, `prover::prove_batch`, on the canonical
/// batch under the mock prover (no `SP1_PROVER` set): it builds the guest's
/// witness, runs the program in the zkVM on it and holds what the program
/// commits to the native run's public values. Its result is what the
/// submitter sends: the native run's public values and positions, no proof
/// bytes for the mock verifier, the stream the encoder writes, and the
/// post-state the mirror advances to.
#[tokio::test]
async fn the_relay_s_prover_runs_the_guest_on_the_canonical_batch() {
    assert!(
        std::env::var_os("SP1_PROVER").is_none(),
        "this test runs the mock prover"
    );
    let input = build_canonical_batch_input();
    let (pv, positions, events, post) = apply_batch_with_state(&input).unwrap();
    let result = figaro_sequencer::prover::prove_batch(&input)
        .await
        .expect("the relay proves the canonical batch");
    assert_eq!(result.public_values_bytes, pv.abi_encode());
    assert_eq!(result.public_values.new_state_root, pv.new_state_root);
    assert_eq!(
        compute_positions_hash(&result.positions),
        compute_positions_hash(&positions)
    );
    assert_eq!(result.events.uses.len(), events.uses.len());
    assert!(
        result.proof_bytes.is_empty(),
        "the mock prover emits no proof"
    );
    assert_eq!(
        result.operations_bytes,
        figaro_kernel::operation_stream::encode_operation_stream(
            &input.operations,
            &input.usage_claims
        )
    );
    assert_eq!(result.post_state.compute_root(), post.compute_root());
}

#[tokio::test]
async fn pipeline_two_sequential_batches_chain_roots() {
    // Batch 1: commit + attests. Batch 2: the resolve. The second batch's
    // prev root must equal the first's new root.
    let ops = canonical_ops();
    let mirror = StateMirror::genesis();

    let batch1 = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        ops[..3].to_vec(),
        mirror.snapshot().await,
        UsageContext::default(),
    );
    let (pv1, _, _, post1) = apply_batch_with_state(&batch1).unwrap();
    mirror.advance(post1).await;

    let batch2 = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1001,
        ops[3..].to_vec(),
        mirror.snapshot().await,
        UsageContext::default(),
    );
    let (pv2, positions2, _, post2) = apply_batch_with_state(&batch2).unwrap();
    mirror.advance(post2).await;

    assert_eq!(pv2.prev_state_root, pv1.new_state_root, "roots must chain");
    assert_eq!(mirror.state_root().await, pv2.new_state_root);
    // The resolve pays out: the seller its bond back and its payment,
    // 2 × 100 + 100 = 300 ether; the buyer its bond less the payment,
    // 2 × 100 − 100 = 100 ether; and the second batch deposits nothing.
    let ether = |n: u64| {
        alloy_primitives::U256::from(n)
            * alloy_primitives::U256::from(10u64).pow(alloy_primitives::U256::from(18u64))
    };
    let leg = |who: Address| {
        positions2
            .iter()
            .find(|p| p.user == who)
            .unwrap_or_else(|| panic!("a position for {who}"))
    };
    assert_eq!(leg(SELLER1).payout, ether(300), "the seller's payout");
    assert_eq!(leg(BUYER).payout, ether(100), "the buyer's payout");
    assert!(
        positions2.iter().all(|p| p.deposit.is_zero()),
        "the resolve deposits nothing"
    );
}

// ── RPGF usage claims through the sequencer ───────────────────────

#[tokio::test]
async fn mempool_queues_usage_claims_separately_from_ops() {
    let input = build_canonical_batch_input();
    let mp = mempool();

    assert_eq!(mp.usage_len().await, 0);
    let pending = mp
        .submit_usage_claim(input.usage_claims[0].clone())
        .await
        .expect("a well-formed claim is accepted");
    assert_eq!(pending, 1);

    // Its own queue: a claim is not a FigaroCore operation and must not be
    // counted as one.
    assert_eq!(mp.len().await, 0, "claims do not enter the op queue");
    assert_eq!(mp.usage_len().await, 1);

    assert_eq!(mp.drain_usage().await.len(), 1);
    assert_eq!(mp.usage_len().await, 0, "draining empties the queue");
}

/// Claims drained into a batch that then failed come back at the front of
/// the claim queue, in their order, ahead of a claim admitted meanwhile; and
/// they are known again, so the same claim submitted anew is not queued twice.
#[tokio::test]
async fn usage_claims_requeued_after_a_failed_batch_come_first_in_their_order() {
    let input = build_canonical_batch_input();
    let first = input.usage_claims[0].clone();
    let mut second = first.clone();
    second.order.salt += alloy_primitives::U256::from(1u64);
    let mut later = first.clone();
    later.order.salt += alloy_primitives::U256::from(2u64);

    let mp = mempool();
    mp.submit_usage_claim(first.clone()).await.unwrap();
    mp.submit_usage_claim(second.clone()).await.unwrap();
    let drained = mp.drain_usage().await;
    assert_eq!(drained.len(), 2);
    mp.submit_usage_claim(later.clone()).await.unwrap();

    mp.requeue_usage(drained).await;
    assert_eq!(mp.usage_len().await, 3);
    // Known again: submitting a requeued claim enqueues nothing.
    assert_eq!(mp.submit_usage_claim(first.clone()).await.unwrap(), 3);

    let salts: Vec<_> = mp
        .drain_usage()
        .await
        .into_iter()
        .map(|c| c.order.salt)
        .collect();
    assert_eq!(
        salts,
        vec![first.order.salt, second.order.salt, later.order.salt],
        "the requeued claims first, in their order, then the one admitted meanwhile"
    );
}

/// Only a process's first order names its process design: a provenance on
/// an order whose signed `processId` is not zero is refused at the door, as
/// the guest would refuse it, and so is a provenance naming a zero process
/// design, which names none.
#[tokio::test]
async fn mempool_refuses_a_provenance_the_guest_would_refuse() {
    let input = build_canonical_batch_input();
    let provenance = |process_design_hash: B256| {
        Some(UsageProvenance {
            agreement_hash: B256::repeat_byte(0xa1),
            process_design_hash,
            inclusion_proof: vec![],
        })
    };
    let mut not_first = input.usage_claims[0].clone();
    not_first.order.process_id = B256::repeat_byte(0x77);
    not_first.provenance = provenance(B256::repeat_byte(0xa2));
    let err = mempool()
        .submit_usage_claim(not_first)
        .await
        .unwrap_err()
        .to_string();
    assert!(err.contains("first order"), "{err}");

    let mut zero = input.usage_claims[0].clone();
    zero.provenance = provenance(B256::ZERO);
    let err = mempool()
        .submit_usage_claim(zero)
        .await
        .unwrap_err()
        .to_string();
    assert!(err.contains("zero process design"), "{err}");
}

/// A first order's claim naming its process design takes the place of a
/// claim of the same (process, seller) naming none, whatever their order:
/// the guest keeps the one naming it, so the batch carries that one alone.
#[test]
fn claim_filter_keeps_the_first_order_s_claim_naming_its_process_design() {
    let provenance_key = keccak256(b"figaro-agreement-provenance");
    let agreement = keccak256(b"an-agreement");
    let process_design = keccak256(b"a-process-design");
    let leaf_data = keccak256(provenance_leaf_bytes(&agreement, &process_design));
    let mut preimage = [0u8; 64];
    preimage[..32].copy_from_slice(provenance_key.as_slice());
    preimage[32..].copy_from_slice(leaf_data.as_slice());

    let input = build_canonical_batch_input();
    let domain = domain();
    let buyer_key = make_signing_key(BUYER_KEY);
    let seller_key = make_signing_key(SELLER1_KEY);
    let order = Commitment {
        checkout_hash: keccak256(keccak256(preimage)),
        ..input.usage_claims[0].order.clone()
    };
    let (_, process_id) = derive_commitment_ids(&domain, &order);
    let ops = vec![
        KernelOp::Commit {
            commitment: order.clone(),
            buyer_sig: sign_commitment(&order, &domain, &buyer_key),
            seller_sig: sign_commitment(&order, &domain, &seller_key),
        },
        KernelOp::Resolve {
            process_id,
            running_total: order.payment,
            commitments: vec![order.clone()],
            buyer_sig: sign_digest(
                &buyer_key,
                &typed_data_hash(&domain, &resolve_struct_hash(&process_id, &order.payment)),
            ),
        },
    ];
    let plain = UsageClaim {
        order: order.clone(),
        provenance: None,
    };
    let naming = UsageClaim {
        order,
        provenance: Some(UsageProvenance {
            agreement_hash: agreement,
            process_design_hash: process_design,
            inclusion_proof: vec![],
        }),
    };
    let as_json = |c: &UsageClaim| serde_json::to_value(c).unwrap();
    for claims in [
        vec![plain.clone(), naming.clone()],
        vec![naming.clone(), plain.clone()],
    ] {
        let (kept, dropped) = assembler::filter_applicable_claims(
            CHAIN_ID,
            CORE,
            1000,
            &empty_snapshot(),
            &ops,
            claims,
        );
        assert_eq!(
            kept.iter().map(as_json).collect::<Vec<_>>(),
            vec![as_json(&naming)],
            "{dropped:?}"
        );
        assert_eq!(dropped.len(), 1);
        assert_eq!(as_json(&dropped[0].0), as_json(&plain));
    }
}

/// The proof program accepts a batch carrying ONLY usage claims — its uses
/// ride the public values to the counter, though it moves no state. The
/// sequencer must be able to form such a batch, or a claim submitted after
/// the last trade of a period would sit in the mempool forever waiting for an
/// op that never comes; that decision is the batch loop's (`batch_loop::tick`).
#[tokio::test]
async fn the_proof_program_accepts_a_batch_of_claims_alone() {
    let input = build_canonical_batch_input();

    // Resolve the process first, WITHOUT crediting it.
    let ops_only = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        input.operations.clone(),
        empty_snapshot(),
        UsageContext::default(),
    );
    let (_, _, events_before, post) =
        apply_batch_with_state(&ops_only).expect("ops-only batch applies");
    assert!(events_before.uses.is_empty(), "nothing credited yet");

    // Now a batch with NO operations, carrying only the claim.
    let claims_only = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1001,
        vec![],
        post.to_snapshot(),
        UsageContext {
            claims: input.usage_claims.clone(),
            period: input.usage_period,
        },
    );
    let (pv, positions, events, _) =
        apply_batch_with_state(&claims_only).expect("claims-only batch applies");

    assert!(positions.is_empty(), "no value moves — nothing was traded");
    assert_eq!(events.uses.len(), 1, "the process's seller is one use");
    assert_eq!(
        pv.prev_state_root, pv.new_state_root,
        "and the root stays: a claim moves no state, its use rides the public values"
    );
}

/// A batch whose call to the counter reverted whole (`BatchAccrualSkipped`:
/// a period boundary crossed in flight) resolved its trade and counted none of
/// its uses. The relay keeps no claim once its batch lands, so the same claim
/// is sent again (`SequencerClient.submitUsageClaim`, the uses found with the
/// SDK's `fetchSkippedBatchUses`): the relay admits it, its pre-check keeps it
/// against the state the first batch left, and a later batch carries the same
/// use under the period then open (`docs/DESIGN_DECISIONS.md` § 19).
#[tokio::test]
async fn a_use_its_batch_left_uncounted_rides_a_later_batch() {
    let input = build_canonical_batch_input();
    let claim = input.usage_claims[0].clone();
    let mp = mempool();

    // Batch 1: the trade and its claim, under the period the relay read.
    mp.submit_usage_claim(claim.clone())
        .await
        .expect("the claim is admitted");
    let claims = mp.drain_usage().await;
    let (kept, dropped) = assembler::filter_applicable_claims(
        CHAIN_ID,
        CORE,
        1000,
        &empty_snapshot(),
        &input.operations,
        claims,
    );
    assert!(dropped.is_empty(), "{dropped:?}");
    let first = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        input.operations.clone(),
        empty_snapshot(),
        UsageContext {
            claims: kept,
            period: input.usage_period,
        },
    );
    let (_, _, events1, post1) = apply_batch_with_state(&first).expect("batch 1 applies");
    assert_eq!(
        events1.uses.len(),
        1,
        "batch 1 hands the use to the counter"
    );

    // The counter refused batch 1's call whole; nothing of it was counted.
    // The claim is sent again, and the relay holds nothing that refuses it.
    assert_eq!(
        mp.submit_usage_claim(claim)
            .await
            .expect("the claim is admitted again"),
        1,
        "one claim waits"
    );
    let claims = mp.drain_usage().await;
    let (kept, dropped) = assembler::filter_applicable_claims(
        CHAIN_ID,
        CORE,
        1001,
        &post1.to_snapshot(),
        &[],
        claims,
    );
    assert!(
        dropped.is_empty(),
        "a use carried by an earlier batch is still provable: {dropped:?}"
    );

    // Batch 2: no operation, the claim alone, under the next period.
    let next_period = input.usage_period + 1;
    let second = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1001,
        vec![],
        post1.to_snapshot(),
        UsageContext {
            claims: kept,
            period: next_period,
        },
    );
    let (_, _, events2, _) = apply_batch_with_state(&second).expect("batch 2 applies");
    assert_eq!(
        events2.uses.len(),
        1,
        "batch 2 hands the same use to the counter"
    );
    assert_eq!(events2.usage_period, next_period);
    let (u1, u2) = (&events1.uses[0], &events2.uses[0]);
    assert_eq!(u2.process_design_hash, u1.process_design_hash);
    assert_eq!(u2.process_id, u1.process_id);
    assert_eq!(u2.seller, u1.seller);
}

// ── Public-endpoint bounds: idempotency, caps, body limit ─────────

#[tokio::test]
async fn mempool_duplicate_commit_is_idempotent() {
    // Same commitment re-submitted → the ORIGINAL acknowledgment, and the
    // queue holds one copy.
    let mp = mempool();
    let ops = canonical_ops();
    let first = mp.submit(ops[0].clone()).await.unwrap();
    assert!(!first.duplicate);
    let second = mp.submit(ops[0].clone()).await.unwrap();
    assert_eq!(second.id, first.id, "same acknowledgment");
    assert!(second.duplicate);
    assert_eq!(mp.len().await, 1, "no duplicate enqueued");
}

#[tokio::test]
async fn mempool_duplicate_usage_claim_is_idempotent() {
    let input = build_canonical_batch_input();
    let mp = mempool();
    let claim = input.usage_claims[0].clone();
    assert_eq!(mp.submit_usage_claim(claim.clone()).await.unwrap(), 1);
    assert_eq!(
        mp.submit_usage_claim(claim).await.unwrap(),
        1,
        "still one pending"
    );
    assert_eq!(mp.usage_len().await, 1);
}

#[tokio::test]
async fn mempool_at_cap_evicts_the_newcomer() {
    // Deterministic eviction policy: at capacity the ARRIVING op is
    // refused; acknowledged ops are never silently dropped.
    let mp = Mempool::with_caps(CHAIN_ID, CORE, 1, 1);
    let ops = canonical_ops();
    assert!(mp.submit(ops[0].clone()).await.is_ok());
    let err = mp.submit(ops[3].clone()).await.unwrap_err();
    assert_eq!(err, SubmitError::Full);
    assert_eq!(mp.len().await, 1, "the acknowledged op is untouched");

    let input = build_canonical_batch_input();
    let mut other = input.usage_claims[0].clone();
    assert!(mp
        .submit_usage_claim(input.usage_claims[0].clone())
        .await
        .is_ok());
    other.order.salt += alloy_primitives::U256::from(1u64);
    let err = mp.submit_usage_claim(other).await.unwrap_err();
    assert_eq!(err, SubmitError::Full);
}

#[tokio::test]
async fn mempool_requeue_is_cap_exempt_and_restores_dedup() {
    // Acknowledged ops re-queued after a transient resolution failure must
    // come back even at cap — and stay deduplicated against resubmission.
    let mp = Mempool::with_caps(CHAIN_ID, CORE, 1, 1);
    let ops = canonical_ops();
    let first = mp.submit(ops[0].clone()).await.unwrap();
    let drained = mp.drain().await;
    mp.requeue(drained).await;
    assert_eq!(mp.len().await, 1);
    let again = mp.submit(ops[0].clone()).await.unwrap();
    assert_eq!(again.id, first.id, "requeue restores the dedup index");
    assert!(again.duplicate);
}

#[tokio::test]
async fn api_submit_full_mempool_returns_503_structured() {
    let state = AppState {
        mempool: Mempool::with_caps(CHAIN_ID, CORE, 1, 1),
        ..test_app_state()
    };
    let app = api::router(state.clone(), ApiConfig::default());
    let ops = canonical_ops();
    state.mempool.submit(ops[0].clone()).await.unwrap();

    let body = serde_json::json!({ "operation": ops[3] });
    let req = Request::builder()
        .method("POST")
        .uri("/submit")
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(&body).unwrap()))
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(
        json["error"].as_str().unwrap().contains("mempool full"),
        "{json}"
    );
}

#[tokio::test]
async fn api_submit_oversized_body_returns_413_structured() {
    let app = api::router(
        test_app_state(),
        ApiConfig {
            max_body_bytes: 256,
            ..ApiConfig::default()
        },
    );
    let body = serde_json::json!({ "operation": &canonical_ops()[0] });
    let bytes = serde_json::to_vec(&body).unwrap();
    assert!(bytes.len() > 256, "fixture must exceed the test limit");
    let req = Request::builder()
        .method("POST")
        .uri("/submit")
        .header("content-type", "application/json")
        .body(Body::from(bytes))
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(json["error"].is_string(), "structured error body: {json}");
}

#[tokio::test]
async fn api_submit_malformed_json_returns_400_structured() {
    let app = api::router(test_app_state(), ApiConfig::default());
    let req = Request::builder()
        .method("POST")
        .uri("/submit")
        .header("content-type", "application/json")
        .body(Body::from("{ not json"))
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(json["error"].is_string(), "structured error body: {json}");
}

#[tokio::test]
async fn api_submit_duplicate_returns_same_id() {
    let state = test_app_state();
    let app = api::router(state.clone(), ApiConfig::default());
    let op = &canonical_ops()[0];
    let body = serde_json::to_vec(&serde_json::json!({ "operation": op })).unwrap();

    let mut ids = Vec::new();
    for _ in 0..2 {
        let req = Request::builder()
            .method("POST")
            .uri("/submit")
            .header("content-type", "application/json")
            .body(Body::from(body.clone()))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        ids.push(json["id"].as_u64().unwrap());
    }
    assert_eq!(ids[0], ids[1], "same acknowledgment for a re-submission");
    assert_eq!(state.mempool.len().await, 1);
}

#[tokio::test]
async fn api_health_returns_liveness_and_counts() {
    let state = test_app_state();
    let app = api::router(state.clone(), ApiConfig::default());
    state
        .mempool
        .submit(canonical_ops()[0].clone())
        .await
        .unwrap();

    let req = Request::builder()
        .uri("/health")
        .body(Body::empty())
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["status"], "ok");
    assert_eq!(json["pending_ops"], 1);
    assert_eq!(json["pending_usage_claims"], 0);
    assert_eq!(json["batches_settled"], 0);
}

// ── Integration: HTTP submission → formed batch ───────────────────

/// A commitment POSTed to the public endpoint flows into a formed batch:
/// HTTP admission → mempool → stateful filter → assembled batch → the
/// the mirror applies it and the committed order exists in the post-state.
#[tokio::test]
async fn pipeline_http_submission_flows_into_formed_batch() {
    let state = test_app_state();
    let app = api::router(state.clone(), ApiConfig::default());

    let op = &canonical_ops()[0];
    let body = serde_json::json!({ "operation": op });
    let req = Request::builder()
        .method("POST")
        .uri("/submit")
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(&body).unwrap()))
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    // The batch loop's exact pipeline: drain → filter → assemble → apply.
    let pending = state.mempool.drain().await;
    assert_eq!(pending.len(), 1);
    let prev = state.state_mirror.snapshot().await;
    let (valid, poison) = assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &prev, pending);
    assert!(poison.is_empty(), "{poison:?}");

    let ops: Vec<_> = valid.iter().map(|p| p.op.clone()).collect();
    let batch = assembler::assemble_batch(CHAIN_ID, CORE, 1000, ops, prev, UsageContext::default());
    assert_eq!(
        batch.operations.len(),
        1,
        "the submitted commit rides the batch"
    );

    let (pv, _, _, post) = apply_batch_with_state(&batch).unwrap();
    assert_ne!(pv.prev_state_root, pv.new_state_root);
    let snap = post.to_snapshot();
    assert_eq!(
        snap.order_status.len(),
        1,
        "the committed order exists in post-state"
    );

    state.state_mirror.advance(post).await;
    assert_eq!(state.state_mirror.state_root().await, pv.new_state_root);
}

/// A bond paid through a swap is direct path only: `KernelOp::Commit` carries
/// no funding leg, and the published format (`relay-wire.schema.json`) names
/// none (`additionalProperties: false`). The door refuses a body that names
/// one, at any depth, with `422` and the field's path, and queues nothing:
/// a leg the relay dropped in silence would leave its sender believing the
/// swap paid the bond.
#[tokio::test]
async fn the_door_refuses_a_funding_leg_and_queues_nothing() {
    let op = canonical_ops()[0].clone();
    let funding = serde_json::json!({
        "router": format!("{:#x}", Address::repeat_byte(0x5a)),
        "tokenIn": format!("{:#x}", Address::repeat_byte(0x7e)),
        "amountIn": "1000000000000000000000",
        "payer": format!("{:#x}", Address::repeat_byte(0xfa)),
    });

    let mut inside = serde_json::to_value(&op).unwrap();
    inside["Commit"]["funding"] = funding.clone();
    let beside = serde_json::to_value(&op).unwrap();
    let mut in_a_signature = serde_json::to_value(&op).unwrap();
    in_a_signature["Commit"]["buyer_sig"]["payer"] = serde_json::json!("0xfa");
    for (body, path) in [
        (
            serde_json::json!({ "operation": inside }),
            "operation.Commit.funding",
        ),
        (
            serde_json::json!({ "operation": beside, "funding": funding }),
            "funding",
        ),
        (
            serde_json::json!({ "operation": in_a_signature }),
            "operation.Commit.buyer_sig.payer",
        ),
    ] {
        let state = test_app_state();
        let app = api::router(state.clone(), ApiConfig::default());
        let (status, answer_body) = answer(&app, json_post("/submit", &body)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer_body}");
        assert_eq!(
            answer_body,
            serde_json::json!({
                "error": format!(
                    "unknown field `{path}`: the relay's wire format names no such field"
                )
            })
        );
        assert_eq!(state.mempool.len().await, 0, "nothing is queued");
    }

    // A usage claim's body is held to its fields the same way.
    let state = test_app_state();
    let app = api::router(state.clone(), ApiConfig::default());
    let mut claim = serde_json::to_value(&build_canonical_batch_input().usage_claims[0]).unwrap();
    claim["weight"] = serde_json::json!(2);
    let (status, answer_body) = answer(
        &app,
        json_post("/submit-usage", &serde_json::json!({ "claim": claim })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer_body}");
    assert_eq!(
        answer_body["error"],
        "unknown field `claim.weight`: the relay's wire format names no such field"
    );
}

/// The control: the same commit with only the fields the format names, its
/// amounts written as decimal strings where the relay writes hex (the format
/// takes both), is admitted and queued as sent; the batch pulls both bonds
/// from the parties' own balances, the buyer twice the payment and the
/// seller twice the running total, and nothing from anyone else.
#[tokio::test]
async fn the_door_admits_a_commit_carrying_only_the_named_fields() {
    let state = test_app_state();
    let app = api::router(state.clone(), ApiConfig::default());

    let op = canonical_ops()[0].clone();
    let KernelOp::Commit { commitment, .. } = &op else {
        panic!("ops[0] is the commit");
    };
    let mut operation = serde_json::to_value(&op).unwrap();
    operation["Commit"]["commitment"]["payment"] =
        serde_json::json!(commitment.payment.to_string());
    let (status, answer_body) = answer(
        &app,
        json_post("/submit", &serde_json::json!({ "operation": operation })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "the door admits it: {answer_body}");

    let pending = state.mempool.drain().await;
    assert_eq!(pending.len(), 1);
    assert_eq!(
        serde_json::to_value(&pending[0].op).unwrap(),
        serde_json::to_value(&op).unwrap(),
        "what was queued is the commit as signed"
    );

    let prev = state.state_mirror.snapshot().await;
    let (valid, poison) = assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &prev, pending);
    assert!(poison.is_empty(), "{poison:?}");
    let ops: Vec<_> = valid.iter().map(|p| p.op.clone()).collect();
    let batch = assembler::assemble_batch(CHAIN_ID, CORE, 1000, ops, prev, UsageContext::default());
    let (_, positions, _, _) = apply_batch_with_state(&batch).unwrap();

    let ether = |n: u64| {
        alloy_primitives::U256::from(n)
            * alloy_primitives::U256::from(10u64).pow(alloy_primitives::U256::from(18u64))
    };
    let position = |user: Address| {
        positions
            .iter()
            .find(|p| p.user == user)
            .unwrap_or_else(|| panic!("a position for {user}"))
    };
    assert_ne!(commitment.buyer, commitment.seller, "two parties");
    assert_eq!(positions.len(), 2, "the buyer and the seller, no one else");
    let buyer = position(commitment.buyer);
    assert_eq!(
        buyer.deposit,
        ether(200),
        "the buyer bonds twice the payment of 100 ether"
    );
    assert_eq!(buyer.payout, alloy_primitives::U256::ZERO);
    let seller = position(commitment.seller);
    assert_eq!(
        seller.deposit,
        ether(200),
        "the seller bonds twice the running total of 100 ether"
    );
    assert_eq!(seller.payout, alloy_primitives::U256::ZERO);
    assert!(positions.iter().all(|p| p.token == commitment.token));
}

// ── The canonical fixture's ids ─────────────────────────────────

fn domain() -> B256 {
    domain_separator(CHAIN_ID, CORE)
}

/// The canonical fixture's committed order and its process.
fn canonical_ids() -> (B256, B256) {
    let ops = canonical_ops();
    let KernelOp::Commit { commitment, .. } = &ops[0] else {
        panic!("ops[0] is the commit");
    };
    derive_commitment_ids(&domain(), commitment)
}

// ── Mempool: a dedup slot belongs to the op the proof will accept ─────

/// The canonical resolve, taken apart.
fn canonical_resolve() -> (B256, alloy_primitives::U256, Vec<Commitment>, Signature) {
    match &canonical_ops()[3] {
        KernelOp::Resolve {
            process_id,
            running_total,
            commitments,
            buyer_sig,
        } => (
            *process_id,
            *running_total,
            commitments.clone(),
            buyer_sig.clone(),
        ),
        other => panic!("canonical ops[3] is the resolve, got {other:?}"),
    }
}

#[tokio::test]
async fn mempool_resolve_signed_by_a_stranger_does_not_take_the_buyers_slot() {
    // Anyone can sign a resolve for any process id; `Mempool::submit` does not
    // check the root buyer (the door's `refuse_unknown` does). A stranger's
    // resolve must not make the buyer's a duplicate.
    let (process_id, running_total, commitments, buyer_sig) = canonical_resolve();
    let domain = domain_separator(CHAIN_ID, CORE);
    let digest = typed_data_hash(&domain, &resolve_struct_hash(&process_id, &running_total));
    let stranger_sig = sign_digest(&make_signing_key(SELLER1_KEY), &digest);

    let mp = mempool();
    mp.submit(canonical_ops()[0].clone()).await.unwrap();
    let squat = mp
        .submit(KernelOp::Resolve {
            process_id,
            running_total,
            commitments: commitments.clone(),
            buyer_sig: stranger_sig,
        })
        .await
        .unwrap();
    let real = mp
        .submit(KernelOp::Resolve {
            process_id,
            running_total,
            commitments,
            buyer_sig,
        })
        .await
        .unwrap();
    assert!(!real.duplicate, "the buyer's resolve is its own submission");
    assert_ne!(real.id, squat.id);
    assert_eq!(mp.len().await, 3);

    // At batch formation the stranger's is dropped and the buyer's resolves.
    let (valid, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &empty_snapshot(), mp.drain().await);
    assert_eq!(poison.len(), 1);
    assert_eq!(poison[0].0.id, squat.id);
    assert!(
        valid.iter().any(|p| p.id == real.id),
        "the buyer's resolve is in the batch"
    );
}

#[tokio::test]
async fn mempool_resolve_with_another_order_list_does_not_take_the_slot() {
    // The buyer signs the process id and its cumulative value; the order
    // list rides unsigned. The buyer's signature replayed over a list the
    // proof refuses must not make the complete resolve a duplicate.
    let (process_id, running_total, commitments, buyer_sig) = canonical_resolve();
    let mp = mempool();
    let squat = mp
        .submit(KernelOp::Resolve {
            process_id,
            running_total,
            commitments: vec![],
            buyer_sig: buyer_sig.clone(),
        })
        .await
        .unwrap();
    let real = mp
        .submit(KernelOp::Resolve {
            process_id,
            running_total,
            commitments,
            buyer_sig,
        })
        .await
        .unwrap();
    assert!(!real.duplicate);
    assert_ne!(real.id, squat.id);
}

#[tokio::test]
async fn mempool_duplicate_resolve_is_idempotent() {
    let mp = mempool();
    let resolve = canonical_ops()[3].clone();
    let first = mp.submit(resolve.clone()).await.unwrap();
    let second = mp.submit(resolve).await.unwrap();
    assert_eq!(second.id, first.id);
    assert!(second.duplicate);
    assert_eq!(mp.len().await, 1);
}

// ── The state on disk: the verifier's root has a preimage on this host ──

fn temp_state(tag: &str) -> std::path::PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!("figaro-state-{tag}-{nanos}.json"))
}

/// The canonical batch applied to genesis: the state it produces, held the
/// way the batch loop holds it before sending.
fn canonical_next() -> NextState {
    let batch = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        canonical_ops(),
        empty_snapshot(),
        UsageContext::default(),
    );
    let (pv, _, _, post) = apply_batch_with_state(&batch).expect("the canonical batch applies");
    NextState {
        root: pv.new_state_root,
        state: post.to_snapshot(),
        prev_root: pv.prev_state_root,
    }
}

/// A held state with the given roots; its state content is not what the
/// test is about.
fn next_between(prev: B256, root: B256) -> NextState {
    let mut next = canonical_next();
    next.root = root;
    next.prev_root = prev;
    next
}

#[tokio::test]
async fn state_store_kept_state_survives_a_restart() {
    let path = temp_state("kept");
    let next = canonical_next();
    assert_ne!(next.root, StateMirror::genesis().state_root().await);

    let (store, kept) = StateStore::open(Some(path.clone())).await.unwrap();
    assert!(kept.is_none(), "a first run holds no kept state");
    store.hold_next(next.clone()).await.unwrap();
    store.keep(next.root, &next.state).await.unwrap();
    drop(store);

    // A restart: the mirror starts on the kept state, and its root — through
    // the file and back — is the one the batch committed.
    let (store, kept) = StateStore::open(Some(path.clone())).await.unwrap();
    let mirror = StateMirror::from_snapshot(kept.expect("the kept state is on disk"));
    assert_eq!(mirror.state_root().await, next.root);
    assert!(
        store.next_roots().await.is_empty(),
        "the journal holds no entry for the landed batch"
    );
    assert!(matches!(
        held_state_for(&mirror, &store, next.root).await,
        Some(Held::Current)
    ));
}

#[tokio::test]
async fn state_store_holds_the_next_state_across_a_crash_before_the_receipt() {
    // Held, sent, and the relay dies before it reads the receipt or keeps
    // anything. The batch landed. A restart finds the verifier's root among
    // the held next states.
    let path = temp_state("crash");
    let next = canonical_next();

    let (store, _) = StateStore::open(Some(path.clone())).await.unwrap();
    store.hold_next(next.clone()).await.unwrap();
    drop(store);

    let (store, kept) = StateStore::open(Some(path.clone())).await.unwrap();
    assert!(kept.is_none());
    let mirror = StateMirror::genesis();
    match held_state_for(&mirror, &store, next.root).await {
        Some(Held::Next(found)) => {
            assert_eq!(found.root, next.root);
            assert_eq!(found.prev_root, mirror.state_root().await);
            let rebuilt = StateMirror::from_snapshot(found.state);
            assert_eq!(rebuilt.state_root().await, next.root);
        }
        other => panic!("the landed batch's state is held, got {other:?}"),
    }
    // The batch did not land: the verifier still holds genesis, and the
    // mirror's own state is the one.
    let genesis_root = mirror.state_root().await;
    assert!(matches!(
        held_state_for(&mirror, &store, genesis_root).await,
        Some(Held::Current)
    ));
}

#[tokio::test]
async fn held_state_for_is_none_when_the_verifiers_root_is_not_held() {
    // Another submitter's batch, or a lost state file: nothing here has the
    // verifier's root, and the relay must build on nothing.
    let next = canonical_next();
    let (store, _) = StateStore::open(Some(temp_state("unheld"))).await.unwrap();
    let mirror = StateMirror::genesis();
    let foreign = B256::repeat_byte(0xee);
    assert!(held_state_for(&mirror, &store, foreign).await.is_none());
    store.hold_next(next).await.unwrap();
    assert!(held_state_for(&mirror, &store, foreign).await.is_none());
}

#[tokio::test]
async fn state_store_holds_a_state_for_as_long_as_its_batch_can_land() {
    // A batch the chain refused can be sent again by anyone while the
    // verifier's root is the batch's previous root: its proof is public.
    // So a held state goes only when the kept root moves off that previous
    // root — never because a transaction failed, and not when a batch that
    // leaves the root where it is (attestations alone) lands.
    let path = temp_state("landable");
    let (p, r1, r2, r3) = (
        B256::repeat_byte(0x0a),
        B256::repeat_byte(0x01),
        B256::repeat_byte(0x02),
        B256::repeat_byte(0x03),
    );
    let (store, _) = StateStore::open(Some(path.clone())).await.unwrap();
    store.hold_next(next_between(p, r1)).await.unwrap();
    store.hold_next(next_between(p, r2)).await.unwrap();
    store.hold_next(next_between(r1, r3)).await.unwrap();
    let state = canonical_next().state;

    // A batch lands that leaves the root at P: everything built on P stays.
    store.keep(p, &state).await.unwrap();
    assert_eq!(store.next_roots().await, vec![r1, r2]);

    // The P→R1 batch lands: the other batch built on P can no longer land;
    // nothing built on R1 is held any more, and R1's own entry is the kept
    // state now.
    store.hold_next(next_between(r1, r3)).await.unwrap();
    store.keep(r1, &state).await.unwrap();
    assert_eq!(store.next_roots().await, vec![r3]);

    // And the journal on disk says the same.
    drop(store);
    let (store, _) = StateStore::open(Some(path)).await.unwrap();
    assert_eq!(store.next_roots().await, vec![r3]);
}

#[tokio::test]
async fn state_store_does_not_replace_a_held_root() {
    // The same ops proved on a later tick produce the same root: the root
    // binds the state, and the entry already on disk stands.
    let (store, _) = StateStore::open(Some(temp_state("held"))).await.unwrap();
    let first = canonical_next();
    let mut second = canonical_next();
    // A different entry under the same root, told apart by its content.
    second.state.order_status.push((B256::repeat_byte(0xEE), 1));
    store.hold_next(first.clone()).await.unwrap();
    store.hold_next(second).await.unwrap();
    assert_eq!(store.next_roots().await, vec![first.root]);
    let held = store.next_for(first.root).await.unwrap();
    assert_eq!(
        held.state.order_status.len(),
        first.state.order_status.len()
    );
}

#[tokio::test]
async fn state_store_refuses_a_kept_file_that_does_not_parse() {
    // A damaged state file is an error at start, never a silent genesis.
    let path = temp_state("damaged");
    tokio::fs::write(&path, b"{ not a state").await.unwrap();
    let err = StateStore::open(Some(path))
        .await
        .err()
        .expect("a damaged file is refused");
    assert!(err.contains("does not parse"), "{err}");
}

#[tokio::test]
async fn state_store_refuses_a_journal_that_does_not_parse() {
    // The journal is written whole, so a record that does not parse is
    // damage — and the damaged record may be the verifier's next root.
    let path = temp_state("journal");
    let (store, _) = StateStore::open(Some(path.clone())).await.unwrap();
    store.hold_next(canonical_next()).await.unwrap();
    drop(store);
    let mut journal = path.clone().into_os_string();
    journal.push(".next.jsonl");
    let mut contents = tokio::fs::read(&journal).await.unwrap();
    contents.extend_from_slice(b"{\"root\":\"0x12");
    tokio::fs::write(&journal, contents).await.unwrap();

    let err = StateStore::open(Some(path))
        .await
        .err()
        .expect("a damaged journal is refused");
    assert!(err.contains("next-state journal"), "{err}");
}

#[tokio::test]
async fn state_store_without_a_path_holds_for_the_process_only() {
    let next = canonical_next();
    let (store, kept) = StateStore::open(None).await.unwrap();
    assert!(kept.is_none());
    store.hold_next(next.clone()).await.unwrap();
    assert!(store.next_for(next.root).await.is_some());
    store.keep(next.root, &next.state).await.unwrap();
    assert!(store.next_roots().await.is_empty());
}

// ── Mempool: an attestation's witness is part of its identity ─────────

#[tokio::test]
async fn mempool_attest_with_another_clause_data_hash_does_not_take_the_slot() {
    // The witness is not under the signature, and admission runs the guest's
    // inclusion gate: a copy of an attestation whose clauseData hash differs
    // is refused at the door and never makes the real one a duplicate.
    let real_op = canonical_ops()[1].clone();
    let mut copy = real_op.clone();
    match &mut copy {
        KernelOp::AttestAsSeller { proof, .. } => {
            proof.clause_data_hash = keccak256(b"a clause the agreement does not hold");
        }
        other => panic!("canonical ops[1] is the seller's attestation, got {other:?}"),
    }
    let mp = mempool();
    let squat = mp.submit(copy).await;
    let err = format!(
        "{:?}",
        squat.expect_err("a leaf the agreement does not hold is refused")
    );
    assert!(err.contains("InvalidInclusionProof"), "{err}");
    let real = mp.submit(real_op).await.unwrap();
    assert!(!real.duplicate);
}

// ── A batch is bounded ────────────────────────────────────────────────

#[tokio::test]
async fn mempool_drains_at_most_the_batch_cap_and_keeps_the_rest_queued() {
    let mp = mempool();
    let ops = canonical_ops();
    let mut ids = Vec::new();
    for op in &ops {
        ids.push(mp.submit(op.clone()).await.unwrap().id);
    }
    let first = mp.drain_up_to(3).await;
    assert_eq!(first.iter().map(|p| p.id).collect::<Vec<_>>(), ids[..3]);
    assert_eq!(mp.len().await, 1, "the fourth op waits for the next batch");
    // The one still queued is still deduplicated; the drained ones are not.
    assert!(mp.submit(ops[3].clone()).await.unwrap().duplicate);
    assert!(!mp.submit(ops[0].clone()).await.unwrap().duplicate);
    assert_eq!(mp.drain_up_to(10).await.len(), 2);
}

// ── Funding is one balance per wallet, however many commits draw on it ──

fn commit_from(base: &Commitment, salt: u64, payment: u64) -> PendingOp {
    let c = Commitment {
        salt: alloy_primitives::U256::from(salt),
        payment: alloy_primitives::U256::from(payment),
        running_total: alloy_primitives::U256::from(payment),
        ..base.clone()
    };
    PendingOp {
        id: salt,
        key: B256::with_last_byte(salt as u8),
        op: KernelOp::Commit {
            commitment: c,
            buyer_sig: Signature {
                r: B256::ZERO,
                s: B256::ZERO,
                v: 27,
            },
            seller_sig: Signature {
                r: B256::ZERO,
                s: B256::ZERO,
                v: 27,
            },
        },
        deferred_since: None,
        behind: Vec::new(),
    }
}

#[test]
fn funding_is_allocated_across_a_wallets_commits_in_order() {
    use figaro_sequencer::submitter::allocate_funding;
    use std::collections::HashMap;
    let base = match &canonical_ops()[0] {
        KernelOp::Commit { commitment, .. } => commitment.clone(),
        other => panic!("canonical ops[0] is the commit, got {other:?}"),
    };
    // Bonds are 2 × payment on each side. The buyer holds enough for two
    // commits of 10, not three; the seller is rich.
    let rich = (
        alloy_primitives::U256::from(1_000u64),
        alloy_primitives::U256::from(1_000u64),
    );
    let mut funds = HashMap::new();
    funds.insert(
        (base.token, base.buyer),
        (
            alloy_primitives::U256::from(40u64),
            alloy_primitives::U256::from(1_000u64),
        ),
    );
    funds.insert((base.token, base.seller), rich);
    let ops = vec![
        commit_from(&base, 1, 10),
        commit_from(&base, 2, 10),
        commit_from(&base, 3, 10),
    ];
    // Each commit alone is funded: the old per-commit check passed all three,
    // and the batch reverted when the verifier pulled the sum.
    let (valid, dropped) = allocate_funding(ops, &funds);
    assert_eq!(valid.iter().map(|p| p.id).collect::<Vec<_>>(), vec![1, 2]);
    assert_eq!(dropped.len(), 1);
    assert_eq!(dropped[0].0.id, 3);
    assert!(
        dropped[0].1.contains("already draws 40"),
        "{}",
        dropped[0].1
    );
    assert_eq!(
        dropped[0].2, base.buyer,
        "the drop names the party that fails funding — the revoker a refusal dead-letters"
    );

    // The allowance binds the same way as the balance.
    let mut low_allowance = funds.clone();
    low_allowance.insert(
        (base.token, base.buyer),
        (
            alloy_primitives::U256::from(1_000u64),
            alloy_primitives::U256::from(25u64),
        ),
    );
    let (valid, _) = allocate_funding(
        vec![commit_from(&base, 1, 10), commit_from(&base, 2, 10)],
        &low_allowance,
    );
    assert_eq!(valid.len(), 1);

    // A wallet whose funds could not be read is dropped conservatively.
    let (valid, dropped) = allocate_funding(vec![commit_from(&base, 1, 10)], &HashMap::new());
    assert!(valid.is_empty());
    assert!(dropped[0].1.contains("unverifiable"));

    // Buyer and seller one wallet: both bonds draw on its one balance.
    let mut same = base.clone();
    same.seller = same.buyer;
    let mut one = HashMap::new();
    one.insert(
        (base.token, base.buyer),
        (
            alloy_primitives::U256::from(30u64),
            alloy_primitives::U256::from(1_000u64),
        ),
    );
    let (valid, dropped) = allocate_funding(vec![commit_from(&same, 1, 10)], &one);
    assert!(valid.is_empty(), "40 of bonds from a wallet holding 30");
    assert_eq!(dropped.len(), 1);
}

/// A root commit in a made-up token with a bond near 2^256, signed by both
/// parties' keys: what a stranger who holds both keys can submit.
fn huge_root_commit(
    buyer: (Address, u64),
    seller: (Address, u64),
    salt: u64,
) -> (Commitment, KernelOp) {
    let base = match &canonical_ops()[0] {
        KernelOp::Commit { commitment, .. } => commitment.clone(),
        other => panic!("canonical ops[0] is the commit, got {other:?}"),
    };
    // 7 × 2^250: each bond, 2 × payment, is 14 × 2^250, under 2^256.
    let payment = alloy_primitives::U256::from(7u64) << 250;
    let c = Commitment {
        buyer: buyer.0,
        seller: seller.0,
        token: MADE_UP_TOKEN,
        payment,
        running_total: payment,
        salt: alloy_primitives::U256::from(salt),
        ..base
    };
    let domain = domain_separator(CHAIN_ID, CORE);
    let op = KernelOp::Commit {
        commitment: c.clone(),
        buyer_sig: sign_commitment(&c, &domain, &make_signing_key(buyer.1)),
        seller_sig: sign_commitment(&c, &domain, &make_signing_key(seller.1)),
    };
    (c, op)
}

const MADE_UP_TOKEN: Address = Address::repeat_byte(0x7a);

/// The reported case: three commits that one wallet signs on both sides, in
/// a token whose balance and allowance read U256::MAX, and one honest
/// commit. Each commit draws 28 × 2^250 from the wallet; the third brings
/// its sum past 2^256. Unchecked, the sum wrapped and read as funded, the
/// planner then refused the batch on figaro-kernel's overflow, and the batch
/// loop dead-lettered all four, the honest commit with them.
#[test]
fn bonds_whose_sum_passes_u256_are_not_funded_and_the_honest_commit_stays() {
    use figaro_sequencer::submitter::allocate_funding;
    use std::collections::HashMap;
    let honest = canonical_ops()[0].clone();
    let KernelOp::Commit { commitment: h, .. } = &honest else {
        unreachable!()
    };
    let max = alloy_primitives::U256::MAX;
    let rich = (
        alloy_primitives::U256::from(10u64).pow(alloy_primitives::U256::from(30u64)),
        alloy_primitives::U256::from(10u64).pow(alloy_primitives::U256::from(30u64)),
    );
    let mut balances = HashMap::new();
    balances.insert((MADE_UP_TOKEN, BUYER), (max, max));
    balances.insert((h.token, h.buyer), rich);
    balances.insert((h.token, h.seller), rich);
    let ops: Vec<KernelOp> = (1..=3)
        .map(|salt| huge_root_commit((BUYER, BUYER_KEY), (BUYER, BUYER_KEY), salt).1)
        .chain(std::iter::once(honest.clone()))
        .collect();
    let (valid, dropped) = allocate_funding(pend(ops.clone()), &balances);

    assert_eq!(
        valid.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![1, 2, 4],
        "the two commits the wallet covers, and the honest one"
    );
    assert_eq!(dropped.len(), 1);
    assert_eq!(dropped[0].0.id, 3, "the commit whose sum passes 2^256");
    assert_eq!(dropped[0].2, BUYER, "the drop names the wallet");
    assert!(dropped[0].1.contains("2^256"), "{}", dropped[0].1);

    // What is kept plans: figaro-kernel's deposit sum stays under 2^256.
    let kept = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        valid.iter().map(|p| p.op.clone()).collect(),
        empty_snapshot(),
        UsageContext::default(),
    );
    assert!(apply_batch_with_state(&kept).is_ok());
}

/// The funding filter bounds what a batch's commits draw from each wallet,
/// but not what its resolves pay out: four processes of 7 × 2^250, landed
/// in an earlier batch, pay their seller 84 × 2^250 when all four resolve
/// in one batch, past 2^256. Each resolve applies alone, so the mirror's
/// filter keeps all four. Planning keeps the longest prefix that plans and
/// gives the rest back, where it once failed and the batch loop
/// dead-lettered the whole set, the honest commit in front among them.
#[test]
fn a_batch_whose_payouts_sum_past_u256_keeps_the_prefix_that_plans() {
    let buyer_key = make_signing_key(BUYER_KEY);
    let domain = domain_separator(CHAIN_ID, CORE);
    let roots: Vec<(Commitment, KernelOp)> = (1..=4)
        .map(|salt| huge_root_commit((BUYER, BUYER_KEY), (SELLER1, SELLER1_KEY), salt))
        .collect();
    let landed = landed_after(roots.iter().map(|(_, op)| op.clone()).collect());
    let resolves: Vec<KernelOp> = roots
        .iter()
        .map(|(c, _)| {
            let (_, process_id) = derive_commitment_ids(&domain, c);
            KernelOp::Resolve {
                process_id,
                running_total: c.running_total,
                commitments: vec![c.clone()],
                buyer_sig: sign_digest(
                    &buyer_key,
                    &typed_data_hash(&domain, &resolve_struct_hash(&process_id, &c.running_total)),
                ),
            }
        })
        .collect();
    let honest = canonical_ops()[0].clone();
    let ops: Vec<KernelOp> = std::iter::once(honest)
        .chain(resolves.iter().cloned())
        .collect();

    // The mirror's filter keeps every one: each applies on its own.
    let (valid, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &landed, pend(ops.clone()));
    assert_eq!(valid.len(), 5);
    assert!(poison.is_empty());
    let batch = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        ops.clone(),
        landed,
        UsageContext::default(),
    );
    let whole = apply_batch_with_state(&batch)
        .err()
        .expect("the five together overflow");
    assert!(format!("{whole:?}").contains("Overflow"), "{whole:?}");

    let planned = gas::trim_ops_to_budget(batch, 1_000_000, 1_000_000, 1_000_000, |b| {
        apply_batch_with_state(b)
            .map(|_| b.operations.len() as u64)
            .map_err(|e| e.to_string())
    })
    .expect("a prefix that plans is kept, not the whole set refused");
    assert!(planned.unfit.is_none());
    assert_eq!(
        ops_bytes(&planned.batch.operations),
        ops_bytes(&ops[..4]),
        "the honest commit and the three resolves that plan"
    );
    assert_eq!(
        ops_bytes(&planned.given_back),
        ops_bytes(&ops[4..]),
        "the fourth resolve waits for a batch of its own"
    );
}

// ── The state is rebuilt from the chain, never served ───────────────────
//
// A relay holding nothing rebuilds the state behind the verifier's root from
// the operation streams the verifier logs (`REBUILD_FROM_CHAIN=1`,
// `src/rebuild.rs`, whose inline tests run the rebuild against a chain
// stand-in); no relay serves its state to another, so no relay starts on a
// state another relay chose to serve. This file asserts the absence alone.

#[tokio::test]
async fn the_relay_serves_no_state() {
    let app = api::router(test_app_state(), ApiConfig::default());
    let response = app
        .oneshot(
            Request::builder()
                .uri("/state")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert!(response.headers().get("x-figaro-state-root").is_none());
}

/// The relay mounts `/submit`, `/submit-usage`, `/health` and `/status`, and
/// nothing else (`api::router`). A path it does not mount, among them
/// `/batches`, `/orders/…`, `/processes/…` and `/state`, is answered
/// `404 Not Found`.
#[tokio::test]
async fn a_path_the_relay_does_not_mount_is_not_found() {
    let hash = format!("{:?}", B256::repeat_byte(7));
    for uri in [
        "/batches".to_string(),
        format!("/orders/{hash}"),
        format!("/processes/{hash}"),
        "/state".to_string(),
    ] {
        let app = api::router(test_app_state(), ApiConfig::default());
        let response = app
            .oneshot(with_origin(
                Request::builder().uri(&uri).body(Body::empty()).unwrap(),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "GET {uri}");
    }
}

// ── The batch's cost on chain bounds it ───────────────────────────────
//
// What a batch costs the chain is what it publishes, planned from its own
// execution against the latest block's gas limit under the chain's cap on
// one transaction (`gas.rs`); the operations after the kept prefix go back
// to the mempool untried when the settle would not fit, an operation that
// fits no batch is set aside, and the claims are cut the same way.

fn ops_bytes(ops: &[KernelOp]) -> Vec<u8> {
    serde_json::to_vec(ops).unwrap()
}

#[test]
fn trim_ops_to_budget_keeps_the_longest_fitting_prefix_and_gives_the_rest_back() {
    let input = build_canonical_batch_input();
    assert_eq!(input.operations.len(), 4);
    let claims_were = input.usage_claims.clone();
    // A planned cost of ten per operation: three fit a budget of thirty.
    let planned = gas::trim_ops_to_budget(input.clone(), 1_000, 30, 30, |b| {
        Ok(b.operations.len() as u64 * 10)
    })
    .unwrap();
    assert_eq!(
        ops_bytes(&planned.batch.operations),
        ops_bytes(&input.operations[..3]),
        "the first three are kept"
    );
    assert_eq!(
        ops_bytes(&planned.given_back),
        ops_bytes(&input.operations[3..]),
        "the last goes back, in order"
    );
    assert!(planned.unfit.is_none());
    assert_eq!(
        serde_json::to_vec(&planned.batch.usage_claims).unwrap(),
        serde_json::to_vec(&claims_were).unwrap(),
        "the claims are left for the caller"
    );
    // Everything fits: one execution, nothing goes back.
    let mut probes = 0;
    let planned = gas::trim_ops_to_budget(input.clone(), 1_000, 40, 40, |b| {
        probes += 1;
        Ok(b.operations.len() as u64 * 10)
    })
    .unwrap();
    assert_eq!(planned.batch.operations.len(), 4);
    assert!(planned.given_back.is_empty());
    assert_eq!(probes, 2, "the first alone, then the whole");
    // The estimate's failure is the caller's.
    assert!(gas::trim_ops_to_budget(input, 1_000, 30, 30, |_| Err("no".to_string())).is_err());
}

#[test]
fn an_operation_that_fits_no_batch_is_returned_unfit_and_nothing_is_planned_behind_it() {
    let input = build_canonical_batch_input();
    // The first operation alone costs more than the budget. Without this,
    // it would stand at the front of the queue and empty every batch after
    // it; the rest go back for the caller to filter without it, since the
    // order they were filtered into may have built on it.
    let first = ops_bytes(&input.operations[..1]);
    let mut probes = 0;
    let planned = gas::trim_ops_to_budget(input.clone(), 25, 25, 25, |b| {
        probes += 1;
        Ok(1_000 * b.operations.len() as u64)
    })
    .unwrap();
    let (unfit, planned_gas) = planned.unfit.expect("the first is unfit");
    assert_eq!(planned_gas, 1_000, "with the gas it was planned at");
    assert_eq!(ops_bytes(std::slice::from_ref(&unfit)), first);
    assert!(
        planned.batch.operations.is_empty(),
        "nothing is planned behind it"
    );
    assert_eq!(
        ops_bytes(&planned.given_back),
        ops_bytes(&input.operations[1..]),
        "the rest, in order"
    );
    assert_eq!(probes, 1, "one probe: the first alone");
    // The same operation under a cap it fits but a tick's budget it does
    // not: it is not unfit, nothing is kept, and everything waits.
    let planned = gas::trim_ops_to_budget(input.clone(), 5_000, 25, 25, |b| {
        Ok(1_000 * b.operations.len() as u64)
    })
    .unwrap();
    assert!(planned.unfit.is_none());
    assert!(planned.batch.operations.is_empty());
    assert_eq!(planned.given_back.len(), 4);
    // On a tick that owes the claims their turn, the operations' share is
    // half the budget: an operation that fits the whole budget but not the
    // share is kept alone rather than holding the queue.
    let planned = gas::trim_ops_to_budget(input, 5_000, 1_500, 750, |b| {
        Ok(1_000 * b.operations.len() as u64)
    })
    .unwrap();
    assert!(planned.unfit.is_none());
    assert_eq!(
        planned.batch.operations.len(),
        1,
        "the first alone, under the whole budget"
    );
    assert_eq!(planned.given_back.len(), 3);
}

#[test]
fn a_commit_that_would_grow_a_process_past_one_settle_is_dropped_at_formation() {
    // The mirror holds a process of two orders; three commits grow it, a
    // resolve closes it, and a commit after the resolve starts it over.
    // The commits are sub-orders, under the root order's derived process.
    let base = build_canonical_batch_input();
    let KernelOp::Commit { commitment: c, .. } = &base.operations[0] else {
        panic!("the first op is a commit")
    };
    let process = derive_commitment_ids(&domain(), c).1;
    let mut prev = empty_snapshot();
    prev.processes.push((
        process,
        ProcessState {
            root_buyer: c.buyer,
            token: c.token,
            running_total: c.payment,
            active_order_count: 2,
        },
    ));
    let sub = Commitment {
        process_id: process,
        ..c.clone()
    };
    let commit = |salt: u64| commit_from(&sub, salt, 1);
    let resolve = PendingOp {
        id: 99,
        key: B256::with_last_byte(99),
        op: KernelOp::Resolve {
            process_id: process,
            running_total: alloy_primitives::U256::ZERO,
            commitments: vec![],
            buyer_sig: Signature {
                r: B256::ZERO,
                s: B256::ZERO,
                v: 27,
            },
        },
        deferred_since: None,
        behind: Vec::new(),
    };
    let ops = vec![commit(1), commit(2), commit(3), resolve, commit(4)];
    let (kept, dropped) =
        assembler::filter_commits_within_resolve_capacity(CHAIN_ID, CORE, &prev, ops, 4);
    // Two held plus the first two commits reach four, the cap; the third
    // would make five and is dropped; the resolve closes the process; the
    // commit after it is the first of a new count.
    assert_eq!(
        kept.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![1, 2, 99, 4]
    );
    assert_eq!(dropped.len(), 1);
    assert_eq!(dropped[0].0.id, 3);
    assert!(
        dropped[0]
            .1
            .contains("would grow the process to 5 orders, past the 4"),
        "{}",
        dropped[0].1
    );
    // The bound is the relay's own admission limit, from its SETTLE_GAS_CAP
    // and its own planning model, never a limit the chain enforces.
    assert!(
        dropped[0].1.contains("this relay's own limit"),
        "{}",
        dropped[0].1
    );
    assert!(!dropped[0].1.contains("chain's cap"), "{}", dropped[0].1);
    // A cap of zero keeps no commit at all; the resolve still passes.
    let (kept, dropped) = assembler::filter_commits_within_resolve_capacity(
        CHAIN_ID,
        CORE,
        &prev,
        vec![commit(1)],
        0,
    );
    assert!(kept.is_empty());
    assert_eq!(dropped.len(), 1);
}

#[test]
fn trim_claims_to_budget_cuts_the_claims_and_leaves_the_operations() {
    let mut input = build_canonical_batch_input();
    let claim = input.usage_claims[0].clone();
    input.usage_claims = vec![claim.clone(), claim.clone(), claim];
    // Ten per claim over a fixed fifty for the operations: one claim fits sixty-five.
    let (batch, given_back) = gas::trim_claims_to_budget(input.clone(), 65, |b| {
        Ok(50 + b.usage_claims.len() as u64 * 10)
    })
    .unwrap();
    assert_eq!(batch.operations.len(), 4, "the operations are not touched");
    assert_eq!(batch.usage_claims.len(), 1);
    assert_eq!(given_back.len(), 2);
    // Nothing fits beyond the operations: every claim goes back.
    let (batch, given_back) =
        gas::trim_claims_to_budget(input, 55, |b| Ok(50 + b.usage_claims.len() as u64 * 10))
            .unwrap();
    assert!(batch.usage_claims.is_empty());
    assert_eq!(given_back.len(), 3);
}

// The published stream's replay is the relay's own `rebuild::rebuild_from_chain`,
// tested in `src/rebuild.rs` against a chain stand-in that serves the
// verifier's logs: the canonical batch
// (`the_state_behind_the_verifiers_root_is_rebuilt_from_its_logs`) and a
// two-order resolve whose signed value only the decoder's sum of the listed
// payments recovers (`a_two_order_resolve_is_rebuilt_from_its_stream_to_the_batch_s_root`).

#[test]
fn the_canonical_batch_is_planned_from_its_own_execution_and_fits_a_block() {
    let input = build_canonical_batch_input();
    let (pv, positions, events, _) = apply_batch_with_state(&input).unwrap();
    let items = SettleItems::of(&positions, &events);
    assert!(
        items.positions >= 2,
        "a commit and a resolve net at least two positions"
    );
    assert_eq!(items.attestations, 2, "the two attestations are re-emitted");
    assert_eq!(items.uses, input.usage_claims.len(), "a claim is a use");
    let operations = figaro_kernel::operation_stream::encode_operation_stream(
        &input.operations,
        &input.usage_claims,
    );
    let calldata = settle_calldata(&positions, &events, &pv.abi_encode(), 356, &operations);
    // The calldata is the settle call: its selector, the proof placeholder
    // and the public values, then the items.
    assert!(calldata.len() > 4 + 356 + pv.abi_encode().len());
    let planned = gas::settle_gas_estimate(&calldata, items);
    // The plan, worked by hand. The calldata's 2,916 bytes, 1,307 of them
    // zero, are the ABI encoding of this batch (pinned here, so a change of
    // the encoding fails too): 21,000 + 1,307 × 4 + 1,609 × 16 = 51,972.
    // Then the proof's verification 300,000, the fixed execution 105,000,
    // two positions at 120,000, two attestations at 6,000 and one use at
    // 700,000: 51,972 + 300,000 + 105,000 + 240,000 + 12,000 + 700,000 =
    // 1,408,972.
    assert_eq!(calldata.len(), 2_916);
    assert_eq!(calldata.iter().filter(|b| **b == 0).count(), 1_307);
    assert_eq!(gas::calldata_gas(&calldata), 51_972);
    assert_eq!(planned, 1_408_972, "the canonical batch's plan");
    assert!(
        planned
            > gas::SETTLE_PROOF_VERIFY_GAS
                + gas::SETTLE_FIXED_EXEC_GAS
                + gas::calldata_gas(&calldata)
    );
    assert!(
        planned < gas::settle_gas_budget(30_000_000, gas::DEFAULT_SETTLE_GAS_CAP),
        "the canonical batch fits one transaction under the cap"
    );
    // The same batch with the proof's bytes absent (the mock verifier) plans
    // for fewer calldata bytes and nothing else.
    let without_proof = settle_calldata(&positions, &events, &pv.abi_encode(), 0, &operations);
    assert_eq!(
        planned - gas::settle_gas_estimate(&without_proof, items),
        gas::calldata_gas(&calldata) - gas::calldata_gas(&without_proof)
    );
}

#[tokio::test]
async fn mempool_gives_back_operations_at_the_front_untried() {
    let mp = mempool();
    let ops = canonical_ops();
    let mut ids = Vec::new();
    for op in &ops {
        ids.push(mp.submit(op.clone()).await.unwrap().id);
    }
    let drained = mp.drain_up_to(4).await;
    assert_eq!(drained.len(), 4);
    // The batch was cut to two: the last two go back, untried.
    let mut drained = drained;
    let given_back = drained.split_off(2);
    mp.give_back(given_back).await;
    assert_eq!(mp.len().await, 2);
    // Given back, they are deduplicated again and come out in their order
    // ahead of anything submitted since.
    assert!(mp.submit(ops[2].clone()).await.unwrap().duplicate);
    assert!(!mp.submit(ops[0].clone()).await.unwrap().duplicate);
    let next = mp.drain_up_to(10).await;
    assert_eq!(
        next.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![ids[2], ids[3], next[2].id]
    );
}

#[tokio::test]
async fn mempool_gives_back_no_copy_of_an_operation_resubmitted_meanwhile() {
    let mp = mempool();
    let ops = canonical_ops();
    for op in &ops {
        mp.submit(op.clone()).await.unwrap();
    }
    let drained = mp.drain_up_to(4).await;
    // While the batch was planned, the third operation was submitted again
    // under a new id: the drain had freed its key.
    let resubmitted = mp.submit(ops[2].clone()).await.unwrap();
    assert!(!resubmitted.duplicate);
    let mut drained = drained;
    let given_back = drained.split_off(2);
    let (third_id, fourth_id) = (given_back[0].id, given_back[1].id);
    mp.give_back(given_back).await;
    // One copy of it is queued: the one given back, at the front in the
    // order the fourth was filtered into behind it; the resubmitted copy is
    // gone, and its key is held by the one that stands.
    let next = mp.drain_up_to(10).await;
    assert_eq!(
        next.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![third_id, fourth_id]
    );
    assert_ne!(resubmitted.id, third_id);
}

// ── An operation dropped at batch formation is a recorded failure ─────
//
// Every drop in the batch loop counts on `/status`'s failure surface with
// its reason; the formation filter's poison list — an operation that would
// abort the batch in any order — is no exception.

#[tokio::test]
async fn an_operation_dropped_at_batch_formation_is_recorded_with_its_reason() {
    let failures = FailureLog::default();
    let ops = canonical_ops();
    let dropped = vec![
        (
            PendingOp {
                id: 7,
                key: B256::with_last_byte(7),
                op: ops[0].clone(),
                deferred_since: None,
                behind: Vec::new(),
            },
            "OrderAlreadyExists".to_string(),
        ),
        (
            PendingOp {
                id: 8,
                key: B256::with_last_byte(8),
                op: ops[1].clone(),
                deferred_since: None,
                behind: Vec::new(),
            },
            "UnknownOrder".to_string(),
        ),
    ];
    let recorded = record_dropped(&failures, &dropped, "batch formation").await;
    assert_eq!(recorded, 2);
    let (count, last) = failures.snapshot().await;
    assert_eq!(count, 2, "each dropped operation counts once");
    assert_eq!(
        last.as_deref(),
        Some("dropped at batch formation: UnknownOrder"),
        "the last drop's reason stands"
    );
    // Nothing dropped records nothing.
    assert_eq!(record_dropped(&failures, &[], "batch formation").await, 0);
    assert_eq!(failures.snapshot().await.0, 2);
}

// ── An operation dropped at formation is deferred, bounded in time ────
//
// `formal/RelayState.tla`, `DeferSpec`: an operation that applies against
// no order of its drain, or a commit whose funding could not be read, waits
// apart from the queue; it is drained again only into the room the queue
// leaves empty, its group whole; it is dead-lettered once the window has
// passed since it was first deferred, however often it was retried; its
// time rides on the operation and spends nothing of the re-queue's count.

const WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

fn secs(n: u64) -> std::time::Duration {
    std::time::Duration::from_secs(n)
}

#[tokio::test]
async fn a_deferred_operation_is_drained_only_into_slots_the_queue_leaves_empty() {
    let mp = mempool().with_defer_window(WINDOW);
    let ops = canonical_ops();
    let mut ids = Vec::new();
    for op in &ops {
        ids.push(mp.submit(op.clone()).await.unwrap().id);
    }
    let t0 = std::time::Instant::now();
    let first = mp.drain_up_to(1).await;
    assert!(
        mp.defer(first, t0).await.is_empty(),
        "deferred, not expired"
    );
    assert_eq!(mp.len().await, 4, "a deferred operation still waits");
    // A full drain takes the queue alone: the deferred one displaces nothing.
    let second = mp.drain_up_to(2).await;
    assert_eq!(second.iter().map(|p| p.id).collect::<Vec<_>>(), ids[1..3]);
    // The queue leaves room for one: the deferred one rides in it.
    let third = mp.drain_up_to(2).await;
    assert_eq!(
        third.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![ids[3], ids[0]]
    );
    assert_eq!(mp.len().await, 0);
}

#[tokio::test]
async fn a_deferred_group_is_retried_whole() {
    let mp = mempool().with_defer_window(WINDOW);
    let ops = canonical_ops();
    for op in &ops {
        mp.submit(op.clone()).await.unwrap();
    }
    let t0 = std::time::Instant::now();
    // The commit and what was filtered into its order, deferred together.
    let group = mp.drain_up_to(2).await;
    let group_ids: Vec<u64> = group.iter().map(|p| p.id).collect();
    assert!(mp.defer(group, t0).await.is_empty());
    // Room for one is left after the queue's two operations: the group of two
    // does not split into it.
    let next = mp.drain_up_to(3).await;
    assert_eq!(next.len(), 2, "the queued operations alone: {next:?}");
    // Room for two: the queue is empty, and the group comes back whole.
    let next = mp.drain_up_to(2).await;
    assert_eq!(next.iter().map(|p| p.id).collect::<Vec<_>>(), group_ids);
}

#[tokio::test]
async fn a_deferral_is_bounded_in_time_from_first_deferral_not_in_attempts() {
    let mp = mempool().with_defer_window(WINDOW);
    let ops = canonical_ops();
    mp.submit(ops[3].clone()).await.unwrap();
    let t0 = std::time::Instant::now();
    // Retried at every tick inside the window: never expired, however many
    // attempts it took.
    let mut drained = mp.drain_up_to(10).await;
    for k in 0..30u64 {
        assert!(
            mp.defer(drained, t0 + secs(k)).await.is_empty(),
            "attempt {k} is inside the window"
        );
        drained = mp.drain_up_to(10).await;
        assert_eq!(drained.len(), 1);
    }
    // At the window, counted from the FIRST deferral, it is dead-lettered.
    let expired = mp.defer(drained, t0 + WINDOW).await;
    assert_eq!(expired.len(), 1);
    assert!(expired[0].1.contains("60s"), "{}", expired[0].1);
    assert_eq!(mp.len().await, 0, "and not deferred");

    // Never retried (the queue never leaves room), it expires on time all
    // the same.
    mp.submit(ops[2].clone()).await.unwrap();
    let parked = mp.drain_up_to(1).await;
    assert!(mp.defer(parked, t0).await.is_empty());
    assert!(mp.expire_deferred(t0 + WINDOW - secs(1)).await.is_empty());
    let expired = mp.expire_deferred(t0 + WINDOW).await;
    assert_eq!(expired.len(), 1);
    assert_eq!(mp.len().await, 0);
    // Expired, its key is free: a resubmission is a fresh admission with a
    // fresh clock.
    assert!(!mp.submit(ops[2].clone()).await.unwrap().duplicate);
    let fresh = mp.drain_up_to(1).await;
    assert!(mp.defer(fresh, t0 + WINDOW + secs(1)).await.is_empty());
}

#[tokio::test]
async fn a_deferral_spends_nothing_of_the_requeue_count() {
    // The relay's own cap: deferred as many times as the cap allows
    // re-queues, an op whose deferrals spent the count would be dead-lettered
    // at its first re-queue.
    use figaro_sequencer::mempool::DEFAULT_MAX_REQUEUES;
    let mp = mempool().with_defer_window(WINDOW);
    let ops = canonical_ops();
    mp.submit(ops[0].clone()).await.unwrap();
    let t0 = std::time::Instant::now();
    let mut drained = mp.drain_up_to(1).await;
    for k in 0..u64::from(DEFAULT_MAX_REQUEUES) {
        assert!(mp.defer(drained, t0 + secs(k)).await.is_empty());
        drained = mp.drain_up_to(1).await;
    }
    // Deferred up to the cap, it still has its re-queues.
    assert!(
        mp.requeue(drained).await.is_empty(),
        "the deferrals spent no re-queue"
    );
    // And the re-queue leaves its deferral clock where it was: first deferred
    // at t0, it expires at t0 + the window.
    let drained = mp.drain_up_to(1).await;
    assert_eq!(mp.defer(drained, t0 + WINDOW).await.len(), 1);
}

#[tokio::test]
async fn deferring_drops_a_copy_resubmitted_meanwhile_and_holds_the_key() {
    let mp = mempool().with_defer_window(WINDOW);
    let ops = canonical_ops();
    let first = mp.submit(ops[3].clone()).await.unwrap();
    let drained = mp.drain_up_to(1).await;
    // While the tick ran, the same operation was submitted again under a
    // new id: the drain had freed its key.
    let copy = mp.submit(ops[3].clone()).await.unwrap();
    assert!(!copy.duplicate);
    assert!(mp
        .defer(drained, std::time::Instant::now())
        .await
        .is_empty());
    assert_eq!(mp.len().await, 1, "one copy waits: the deferred one");
    // Deferred, its key is held: a resubmission is a duplicate of it.
    let again = mp.submit(ops[3].clone()).await.unwrap();
    assert!(again.duplicate);
    assert_eq!(again.id, first.id);
    let next = mp.drain_up_to(10).await;
    assert_eq!(
        next.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![first.id]
    );
}

#[tokio::test]
async fn requeue_drops_a_copy_resubmitted_meanwhile() {
    let mp = mempool();
    let ops = canonical_ops();
    let first = mp.submit(ops[0].clone()).await.unwrap();
    let drained = mp.drain_up_to(1).await;
    assert!(!mp.submit(ops[0].clone()).await.unwrap().duplicate);
    assert!(mp.requeue(drained).await.is_empty());
    let next = mp.drain_up_to(10).await;
    assert_eq!(
        next.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![first.id]
    );
}

#[test]
fn what_was_built_on_a_deferred_operation_moves_with_it() {
    let ops = pend(canonical_ops());
    let (commit, rest) = (ops[0].clone(), ops[1..].to_vec());
    // The commit's funding could not be read: it is deferred, and what was
    // filtered into its order no longer applies without it — but applies
    // with it, so it moves with it.
    let (kept, follow, dropped) = assembler::refilter_after_drops(
        CHAIN_ID,
        CORE,
        1000,
        &empty_snapshot(),
        rest.clone(),
        std::slice::from_ref(&commit),
    );
    assert!(kept.is_empty());
    assert_eq!(
        follow.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![2, 3, 4]
    );
    assert!(dropped.is_empty());
    // The commit is refused for good (a verified shortfall): what is built
    // on it is dead-lettered, with the Core's reason.
    let (kept, follow, dropped) =
        assembler::refilter_after_drops(CHAIN_ID, CORE, 1000, &empty_snapshot(), rest, &[]);
    assert!(kept.is_empty());
    assert!(follow.is_empty());
    assert_eq!(dropped.len(), 3);
}

// ── A dropped usage claim counts on /status, apart from operations ─────

#[tokio::test]
async fn a_dropped_usage_claim_is_counted_apart_from_operations() {
    let failures = FailureLog::default();
    let batch = build_canonical_batch_input();
    let claim = UsageClaim {
        provenance: None,
        ..batch
            .usage_claims
            .first()
            .cloned()
            .unwrap_or_else(|| panic!("the canonical batch carries a claim"))
    };
    let dropped = vec![
        (claim.clone(), "not registered".to_string()),
        (claim, "unstaked seller".to_string()),
    ];
    assert_eq!(
        api::record_dropped_claims(&failures, &dropped, "batch formation").await,
        2
    );
    failures
        .record_claims(1, "no usage counter".to_string())
        .await;
    assert_eq!(
        failures.snapshot().await.0,
        0,
        "no operation is dead-lettered"
    );
    let (claims, last) = failures.claims_snapshot().await;
    assert_eq!(claims, 3);
    assert_eq!(last.as_deref(), Some("no usage counter"));

    let state = test_app_state();
    state
        .failures
        .record_claims(2, "would abort the batch proof".to_string())
        .await;
    let app = api::router(state, ApiConfig::default());
    let req = Request::builder()
        .uri("/status")
        .body(Body::empty())
        .unwrap();
    let response = app.oneshot(req).await.unwrap();
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["dropped_usage_claims"], 2);
    assert_eq!(
        json["last_dropped_claim_error"],
        "would abort the batch proof"
    );
    assert_eq!(json["dead_lettered_ops"], 0);
    assert!(json["last_settle_error"].is_null());
}

// ── A permanent Core refusal is dead-lettered at once ───────────────
//
// The deferral is for an operation that may yet apply. Against the landed
// state alone — never the drain's own unlanded operations — a refusal the
// state can only keep (a process or order that exists, is resolved, a
// deadline past, a signature or a witness that fails) is final: dead-lettered
// at once with the Core's reason. One that names a missing dependency
// (an unknown process or order, a list or accumulator a later order may
// complete) is deferred.

#[tokio::test]
async fn a_permanent_kernel_refusal_is_dead_lettered_at_once_and_a_missing_dependency_deferred() {
    let ops = canonical_ops();
    // Landed: the canonical batch committed, attested and resolved.
    let mirror = StateMirror::genesis();
    let batch1 = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        ops.clone(),
        mirror.snapshot().await,
        UsageContext::default(),
    );
    let (_, _, _, post1) = apply_batch_with_state(&batch1).unwrap();
    mirror.advance(post1).await;
    let landed = mirror.snapshot().await;

    let (valid, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1001, &landed, pend(ops.clone()));
    assert!(valid.is_empty());
    let (deferrable, refused, _) =
        assembler::split_permanent_refusals(CHAIN_ID, CORE, 1001, &landed, poison);
    assert!(deferrable.is_empty(), "{deferrable:?}");
    let reasons: Vec<&str> = refused.iter().map(|(_, r)| r.as_str()).collect();
    assert_eq!(refused.len(), 4);
    assert!(reasons[0].contains("ProcessAlreadyExists"), "{reasons:?}");
    assert!(
        reasons[1].contains("OrderAlreadyResolved") && reasons[2].contains("OrderAlreadyResolved"),
        "{reasons:?}"
    );
    assert!(reasons[3].contains("NoActiveOrders"), "{reasons:?}");

    // Nothing landed: what follows the commit names a missing dependency
    // and is deferred.
    let (_, poison) = assembler::filter_applicable_ops(
        CHAIN_ID,
        CORE,
        1000,
        &empty_snapshot(),
        pend(ops[1..].to_vec()),
    );
    let (deferrable, refused, _) =
        assembler::split_permanent_refusals(CHAIN_ID, CORE, 1000, &empty_snapshot(), poison);
    assert!(refused.is_empty(), "{refused:?}");
    assert_eq!(deferrable.len(), 3);

    // A replay refused only against the drain's own unlanded resolve is
    // judged against the landed state, where it names a missing process:
    // deferred, never refused on what has not landed.
    let mut replayed = ops.clone();
    replayed.push(ops[3].clone());
    let (_, poison) =
        assembler::filter_applicable_ops(CHAIN_ID, CORE, 1000, &empty_snapshot(), pend(replayed));
    assert!(poison[0].1.contains("NoActiveOrders"), "{poison:?}");
    let (deferrable, refused, _) =
        assembler::split_permanent_refusals(CHAIN_ID, CORE, 1000, &empty_snapshot(), poison);
    assert!(refused.is_empty(), "{refused:?}");
    assert_eq!(deferrable.len(), 1);

    // A deadline the chain's clock has passed never returns.
    let (_, poison) = assembler::filter_applicable_ops(
        CHAIN_ID,
        CORE,
        3000,
        &empty_snapshot(),
        pend(vec![ops[0].clone()]),
    );
    let (deferrable, refused, _) =
        assembler::split_permanent_refusals(CHAIN_ID, CORE, 3000, &empty_snapshot(), poison);
    assert!(deferrable.is_empty());
    assert!(refused[0].1.contains("DeadlineExpired"), "{}", refused[0].1);
}

fn signed_commit(c: &Commitment) -> KernelOp {
    figaro_prove_test::signed_commit_of(c)
}

fn landed_after(ops: Vec<KernelOp>) -> KernelStateSnapshot {
    let batch = assembler::assemble_batch(
        CHAIN_ID,
        CORE,
        1000,
        ops,
        empty_snapshot(),
        UsageContext::default(),
    );
    let (_, _, _, post) = apply_batch_with_state(&batch).unwrap();
    post.to_snapshot()
}

fn split_alone(
    ts: u64,
    prev: &KernelStateSnapshot,
    ops: Vec<KernelOp>,
) -> (Vec<String>, Vec<String>, Vec<String>) {
    let (_, poison) = assembler::filter_applicable_ops(CHAIN_ID, CORE, ts, prev, pend(ops));
    let (deferrable, refused, built_on) =
        assembler::split_permanent_refusals(CHAIN_ID, CORE, ts, prev, poison);
    let reasons = |v: Vec<(PendingOp, String)>| v.into_iter().map(|(_, r)| r).collect::<Vec<_>>();
    (reasons(deferrable), reasons(refused), reasons(built_on))
}

#[test]
fn a_refusal_is_classified_on_the_fields_it_carries() {
    let (root_op, sub_op, root, sub, process_id, resolve_sig) = two_order_process();
    let both = landed_after(vec![root_op.clone(), sub_op.clone()]);
    // An order list shorter than the active orders only grows shorter.
    let short = KernelOp::Resolve {
        process_id,
        running_total: sub.running_total,
        commitments: vec![root.clone()],
        buyer_sig: resolve_sig.clone(),
    };
    let (d, r, _) = split_alone(1001, &both, vec![short]);
    assert!(d.is_empty(), "{d:?}");
    assert!(
        r[0].contains("IncompleteOrderList(required=2, provided=1)"),
        "{r:?}"
    );
    // A cumulative value the process has already passed never returns.
    let (d, r, _) = split_alone(1001, &both, vec![sub_op.clone()]);
    assert!(d.is_empty(), "{d:?}");
    assert!(r[0].contains("RunningTotalMismatch"), "{r:?}");

    // A resolve authorization signed over a cumulative value the process has
    // already passed never returns.
    let domain = domain_separator(CHAIN_ID, CORE);
    let root_sig = sign_digest(
        &make_signing_key(BUYER_KEY),
        &typed_data_hash(&domain, &resolve_struct_hash(&process_id, &root.payment)),
    );
    let stale = KernelOp::Resolve {
        process_id,
        running_total: root.payment,
        commitments: vec![root.clone(), sub.clone()],
        buyer_sig: root_sig.clone(),
    };
    let (d, r, _) = split_alone(1001, &both, vec![stale]);
    assert!(d.is_empty(), "{d:?}");
    assert!(r[0].contains("StaleResolveAuthorization"), "{r:?}");

    let root_only = landed_after(vec![root_op.clone()]);
    // A resolve authorization signed over a cumulative value not yet
    // reached waits for the order that may bring it.
    let ahead = KernelOp::Resolve {
        process_id,
        running_total: sub.running_total,
        commitments: vec![root.clone(), sub.clone()],
        buyer_sig: resolve_sig.clone(),
    };
    let (d, r, _) = split_alone(1001, &root_only, vec![ahead]);
    assert!(r.is_empty(), "{r:?}");
    assert!(d[0].contains("StaleResolveAuthorization"), "{d:?}");
    // A list longer than the active orders, and a cumulative value not yet
    // reached, wait for the orders that may complete them.
    let long = KernelOp::Resolve {
        process_id,
        running_total: root.payment,
        commitments: vec![root.clone(), sub.clone()],
        buyer_sig: root_sig.clone(),
    };
    let fifth = alloy_primitives::U256::from(5u64);
    let later = Commitment {
        payment: fifth,
        running_total: sub.running_total + fifth,
        salt: sub.salt + alloy_primitives::U256::from(1u64),
        ..sub.clone()
    };
    let (d, r, _) = split_alone(1001, &root_only, vec![long, signed_commit(&later)]);
    assert!(r.is_empty(), "{r:?}");
    assert!(
        d[0].contains("IncompleteOrderList(required=1, provided=2)")
            && d[1].contains("RunningTotalMismatch"),
        "{d:?}"
    );

    // A resolve listing an order of another process names an order that can
    // never be under its own: refused. One listing an order of its own
    // process not yet committed waits.
    let elsewhere = Commitment {
        salt: root.salt + alloy_primitives::U256::from(10u64),
        ..root.clone()
    };
    let foreign = KernelOp::Resolve {
        process_id,
        running_total: root.payment,
        commitments: vec![elsewhere],
        buyer_sig: root_sig.clone(),
    };
    let own = KernelOp::Resolve {
        process_id,
        running_total: root.payment,
        commitments: vec![sub.clone()],
        buyer_sig: root_sig,
    };
    let (d, r, _) = split_alone(1001, &root_only, vec![foreign, own]);
    assert_eq!(r.len(), 1, "{r:?}");
    assert!(r[0].contains("OrderNotCommitted"), "{r:?}");
    assert_eq!(d.len(), 1, "{d:?}");
    assert!(d[0].contains("OrderNotCommitted"), "{d:?}");

    // A resolve signed over a value beyond a resolved process's frozen one
    // is refused for good, never deferred as a value still to come.
    let full = KernelOp::Resolve {
        process_id,
        running_total: sub.running_total,
        commitments: vec![root.clone(), sub.clone()],
        buyer_sig: resolve_sig.clone(),
    };
    let resolved = landed_after(vec![root_op.clone(), sub_op.clone(), full]);
    let beyond_value = sub.running_total + fifth;
    let beyond_sig = sign_digest(
        &make_signing_key(BUYER_KEY),
        &typed_data_hash(&domain, &resolve_struct_hash(&process_id, &beyond_value)),
    );
    let beyond = KernelOp::Resolve {
        process_id,
        running_total: beyond_value,
        commitments: vec![root.clone(), sub.clone()],
        buyer_sig: beyond_sig,
    };
    let (d, r, _) = split_alone(1001, &resolved, vec![beyond]);
    assert!(d.is_empty(), "{d:?}");
    assert!(r[0].contains("NoActiveOrders"), "{r:?}");
}

#[test]
fn what_was_built_on_a_permanently_refused_operation_is_dead_lettered_at_once() {
    let (_, _, root, sub, _, _) = two_order_process();
    let domain = domain_separator(CHAIN_ID, CORE);
    // A root whose deadline the chain has passed, and a sub-order of its
    // process whose own deadline has not.
    let expired_root = Commitment {
        commit_deadline: alloy_primitives::U256::from(1200u64),
        ..root.clone()
    };
    let (_, expired_process) = derive_commitment_ids(&domain, &expired_root);
    let behind = Commitment {
        process_id: expired_process,
        commit_deadline: alloy_primitives::U256::from(5000u64),
        ..sub.clone()
    };
    // An unrelated operation waiting on an order of its own.
    let waiting = canonical_ops()[1].clone();
    let (d, r, b) = split_alone(
        1500,
        &empty_snapshot(),
        vec![
            signed_commit(&expired_root),
            signed_commit(&behind),
            waiting,
        ],
    );
    assert!(r.len() == 1 && r[0].contains("DeadlineExpired"), "{r:?}");
    assert_eq!(b.len(), 1, "the sub-order goes with the root: {b:?}");
    assert!(b[0].contains("DeadlineExpired"), "{b:?}");
    assert_eq!(d.len(), 1, "the unrelated one still waits: {d:?}");
    assert!(d[0].contains("UnknownOrder"), "{d:?}");
}

// ── A deferred group is drained together; each operation keeps its window ──
//
// Each tick's deferrals are grouped by the process they touch: each
// operation touches one process, so a group is one process's operations.
// An operation that never applies, which anyone may
// submit free, on other processes never makes an honest group larger, and
// an honest group needs no more room than its own process's operations. The
// groups decide what is drained together and nothing else: each operation
// is dead-lettered on its own first deferral's window, a dependent moved
// with the operation it was filtered behind goes with that operation, and
// what is left of a group is grouped again (`formal/RelayState.tla`,
// `DeferSpec`: `HonestWindowKept`, `DependentLeavesWithItsDependency`,
// `DrainGroupIsAClass`).

/// A commit on a process of its own, with a pending key and id of `n`.
fn commit_on_its_own_process(n: u8) -> PendingOp {
    let root = match &canonical_ops()[0] {
        KernelOp::Commit { commitment, .. } => commitment.clone(),
        other => panic!("canonical ops[0] is the commit, got {other:?}"),
    };
    PendingOp {
        id: 100 + n as u64,
        key: B256::with_last_byte(100 + n),
        ..commit_from(&root, 1000 + n as u64, 1)
    }
}

#[tokio::test]
async fn deferred_operations_are_grouped_by_the_process_they_touch() {
    let mp = mempool().with_defer_window(WINDOW);
    let honest = pend(canonical_ops());
    let honest_ids: Vec<u64> = honest.iter().map(|p| p.id).collect();
    // One tick defers the process's four operations interleaved with two
    // commits on processes of their own.
    let tick = vec![
        honest[0].clone(),
        commit_on_its_own_process(1),
        honest[1].clone(),
        commit_on_its_own_process(2),
        honest[2].clone(),
        honest[3].clone(),
    ];
    assert!(mp.defer(tick, std::time::Instant::now()).await.is_empty());
    assert_eq!(mp.len().await, 6);
    // Room for four: the process's group comes back whole and alone; the
    // commits on their own processes wait in groups of their own.
    let next = mp.drain_up_to(4).await;
    assert_eq!(next.iter().map(|p| p.id).collect::<Vec<_>>(), honest_ids);
    let rest = mp.drain_up_to(1).await;
    assert_eq!(
        rest.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![101],
        "a group of one fits a room of one"
    );
    assert_eq!(mp.len().await, 1);
}

#[tokio::test]
async fn a_dependent_deferred_with_its_parent_is_dead_lettered_with_it() {
    let ops = pend(canonical_ops());
    let commit = ops[0].clone();
    let t0 = std::time::Instant::now();
    // The commit's funding could not be read: the attestation, filtered into
    // its order, follows it and rides behind it.
    let Refiltered {
        kept,
        follow,
        dropped,
        ..
    } = mempool().refilter_behind_deferred(
        1000,
        &empty_snapshot(),
        vec![ops[1].clone()],
        std::slice::from_ref(&commit),
    );
    assert!(kept.is_empty() && dropped.is_empty());
    let attest = follow[0].clone();
    assert_eq!(attest.behind, vec![commit.key]);

    // At deferral: the commit's window ends as it is deferred again with
    // what was filtered behind it; both are dead-lettered, neither waits.
    let mp = mempool().with_defer_window(WINDOW);
    assert!(mp.defer(vec![commit.clone()], t0).await.is_empty());
    let parent = mp.drain_up_to(10).await;
    let expired = mp
        .defer(vec![parent[0].clone(), attest.clone()], t0 + WINDOW)
        .await;
    assert_eq!(
        expired.iter().map(|(p, _)| p.id).collect::<Vec<_>>(),
        vec![commit.id, attest.id]
    );
    assert_eq!(
        mp.len().await,
        0,
        "the dependent does not wait on a fresh window"
    );

    // At a tick's expiry: the commit's window ends while the two wait.
    let mp = mempool().with_defer_window(WINDOW);
    assert!(mp.defer(vec![commit.clone()], t0).await.is_empty());
    let parent = mp.drain_up_to(10).await;
    assert!(mp
        .defer(
            vec![parent[0].clone(), attest.clone()],
            t0 + WINDOW - secs(1)
        )
        .await
        .is_empty());
    let expired = mp.expire_deferred(t0 + WINDOW).await;
    assert_eq!(
        expired.iter().map(|(p, _)| p.id).collect::<Vec<_>>(),
        vec![commit.id, attest.id]
    );
    assert_eq!(mp.len().await, 0);
}

// ── A resolve listing an order twice never applies ─────────────────────
//
// The Core resolves each listed order once and reads the second listing of
// it as not committed (`OrderNotCommitted`), whatever the state; the list
// rides unsigned, so anyone can replay a buyer's signature over one.
// Admission refuses it: it never waits, and never holds a deferral.

#[tokio::test]
async fn mempool_refuses_a_resolve_listing_an_order_twice() {
    let (_, _, root, sub, process_id, resolve_sig) = two_order_process();
    let mp = mempool();
    let refused = mp
        .submit(KernelOp::Resolve {
            process_id,
            running_total: sub.running_total,
            commitments: vec![root.clone(), root],
            buyer_sig: resolve_sig,
        })
        .await;
    match refused {
        Err(SubmitError::Invalid(why)) => assert!(why.contains("twice"), "{why}"),
        other => panic!("a resolve listing an order twice is refused at admission, got {other:?}"),
    }
    assert_eq!(mp.len().await, 0);
}

// ── The read routes answer a page on another origin ────────────────────
//
// A browser page (the site's `/audit`) reads the relay cross-origin. The
// read routes, `/health` and `/status` (the only two the relay mounts beside
// the submissions, `api::router`), carry `Access-Control-Allow-Origin: *` for
// GET and answer a preflight. The submission
// routes carry none: a JSON submission from a page needs a preflight, so
// without it no page can have its visitors' browsers submit for it, each
// from an address of its own past the per-address limit.

fn with_origin(req: Request<Body>) -> Request<Body> {
    let (mut parts, body) = req.into_parts();
    parts
        .headers
        .insert("origin", "https://reader.example".parse().unwrap());
    Request::from_parts(parts, body)
}

#[tokio::test]
async fn the_read_routes_answer_a_cross_origin_page_and_the_submit_routes_do_not() {
    for uri in ["/health", "/status"] {
        let app = api::router(test_app_state(), ApiConfig::default());
        let req = with_origin(Request::builder().uri(uri).body(Body::empty()).unwrap());
        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK, "GET {uri} is served");
        assert_eq!(
            response
                .headers()
                .get("access-control-allow-origin")
                .map(|v| v.to_str().unwrap()),
            Some("*"),
            "GET {uri} answers any origin"
        );
        // The preflight a page's GET may send.
        let app = api::router(test_app_state(), ApiConfig::default());
        let preflight = with_origin(
            Request::builder()
                .method("OPTIONS")
                .uri(uri)
                .header("access-control-request-method", "GET")
                .body(Body::empty())
                .unwrap(),
        );
        let response = app.oneshot(preflight).await.unwrap();
        assert!(
            response.status().is_success(),
            "OPTIONS {uri}: {}",
            response.status()
        );
        assert_eq!(response.headers()["access-control-allow-origin"], "*");
        let methods = response.headers()["access-control-allow-methods"]
            .to_str()
            .unwrap()
            .to_string();
        assert!(
            methods.contains("GET") && !methods.contains("POST"),
            "{methods}"
        );
    }

    let ops = canonical_ops();
    let app = api::router(test_app_state(), ApiConfig::default());
    let response = app
        .oneshot(from_ip(with_origin(submit_request(&ops[0])), [10, 0, 0, 9]))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        response
            .headers()
            .get("access-control-allow-origin")
            .is_none(),
        "/submit answers no origin"
    );
    for uri in ["/submit", "/submit-usage"] {
        let app = api::router(test_app_state(), ApiConfig::default());
        let preflight = from_ip(
            with_origin(
                Request::builder()
                    .method("OPTIONS")
                    .uri(uri)
                    .header("access-control-request-method", "POST")
                    .body(Body::empty())
                    .unwrap(),
            ),
            [10, 0, 0, 9],
        );
        let response = app.oneshot(preflight).await.unwrap();
        assert!(
            response
                .headers()
                .get("access-control-allow-origin")
                .is_none(),
            "OPTIONS {uri} answers no origin"
        );
    }
}

// A path the relay does not mount answers not found to a page on another
// origin, with no cross-origin header, and its preflight is not answered:
// the cross-origin layers wrap the mounted routes alone. Held with an
// origin listed for the submissions too, so neither layer reaches past its
// routes.
#[tokio::test]
async fn an_unmounted_path_carries_no_cross_origin_header_and_its_preflight_fails() {
    for origins in [&[][..], &[PAGE][..]] {
        for uri in ["/batches", "/"] {
            let app = app_allowing(origins);
            let get = Request::builder()
                .uri(uri)
                .header("origin", PAGE)
                .body(Body::empty())
                .unwrap();
            let response = app.clone().oneshot(get).await.unwrap();
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "GET {uri}");
            assert!(
                response
                    .headers()
                    .get("access-control-allow-origin")
                    .is_none(),
                "GET {uri} ({origins:?}) answers no origin"
            );
            for method in ["GET", "POST"] {
                let preflight = Request::builder()
                    .method("OPTIONS")
                    .uri(uri)
                    .header("origin", PAGE)
                    .header("access-control-request-method", method)
                    .body(Body::empty())
                    .unwrap();
                let response = app.clone().oneshot(preflight).await.unwrap();
                assert!(
                    !response.status().is_success(),
                    "OPTIONS {uri} for {method} ({origins:?}): {}",
                    response.status()
                );
                assert!(
                    response
                        .headers()
                        .get("access-control-allow-origin")
                        .is_none(),
                    "OPTIONS {uri} for {method} ({origins:?}) answers no origin"
                );
            }
        }
    }
}

// ── A cross-origin page cannot submit ──────────────────────────────────
//
// A `text/plain` POST is a CORS simple request: a browser sends it with no
// preflight. The submission routes read their body only as JSON, so such a
// POST is answered `415` and admits nothing.

#[tokio::test]
async fn a_cross_origin_text_plain_submission_is_refused_and_admits_nothing() {
    let state = test_app_state();
    let mp = state.mempool.clone();
    let op = serde_json::json!({ "operation": canonical_ops()[0] });
    let claim = serde_json::json!({ "claim": build_canonical_batch_input().usage_claims[0] });
    for (uri, body) in [("/submit", op), ("/submit-usage", claim)] {
        let app = api::router(state.clone(), ApiConfig::default());
        let req = from_ip(
            with_origin(
                Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header("content-type", "text/plain")
                    .body(Body::from(serde_json::to_vec(&body).unwrap()))
                    .unwrap(),
            ),
            [10, 0, 0, 11],
        );
        let response = app.oneshot(req).await.unwrap();
        assert_eq!(
            response.status(),
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "POST {uri}"
        );
        assert!(
            response
                .headers()
                .get("access-control-allow-origin")
                .is_none(),
            "POST {uri}"
        );
    }
    assert_eq!(mp.len().await, 0);
    assert_eq!(mp.usage_len().await, 0);
}

// ── A read the relay's limits answer still reaches the page ────────────
//
// The cross-origin header sits outside the read routes' timeout and
// in-flight cap, so a `408` carries it; and the in-flight cap is one count
// across every route.

#[tokio::test]
async fn a_timed_out_read_still_answers_a_cross_origin_page() {
    let state = test_app_state();
    // `/health` reads the batch count; held, the read waits past the timeout.
    let held = state.batch_count.write().await;
    let config = ApiConfig {
        request_timeout: std::time::Duration::from_millis(50),
        ..ApiConfig::default()
    };
    let app = api::router(state.clone(), config);
    let req = with_origin(
        Request::builder()
            .uri("/health")
            .body(Body::empty())
            .unwrap(),
    );
    let response = app.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::REQUEST_TIMEOUT);
    assert_eq!(
        response
            .headers()
            .get("access-control-allow-origin")
            .map(|v| v.to_str().unwrap()),
        Some("*")
    );
    drop(held);
}

/// The in-flight cap is one count across the read routes and the
/// submission routes. A read of `/health` is held in flight on the held
/// batch count; with a cap of one, a submission to `/submit`, which waits on
/// nothing else, waits for that one place and lands once the read is let go.
/// With a cap of two, the same submission is answered while the read is held,
/// so the wait above is the cap's.
#[tokio::test]
async fn the_in_flight_cap_is_one_count_across_every_route() {
    let ops = canonical_ops();
    for cap in [1usize, 2] {
        let state = test_app_state();
        let held = state.batch_count.write().await;
        let config = ApiConfig {
            max_in_flight: cap,
            request_timeout: std::time::Duration::from_secs(30),
            ..ApiConfig::default()
        };
        let app = api::router(state.clone(), config);
        // One read in flight, waiting on the held count.
        let first = tokio::spawn(
            app.clone().oneshot(
                Request::builder()
                    .uri("/health")
                    .body(Body::empty())
                    .unwrap(),
            ),
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let second = tokio::spawn(
            app.clone()
                .oneshot(from_ip(submit_request(&ops[0]), [10, 0, 0, 9])),
        );
        let mut second = second;
        if cap == 1 {
            // Nothing can answer it while the read holds the one place, so
            // a wait of any length shows the same: it is still waiting.
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            assert!(
                !second.is_finished(),
                "cap 1: the submission waits for the one place the read holds"
            );
        } else {
            // Answered while the read is still held, however slow the
            // machine: the wait ends on the answer, not on a clock.
            let answered = tokio::time::timeout(std::time::Duration::from_secs(20), &mut second)
                .await
                .expect("cap 2: the submission is answered while the read is held");
            assert_eq!(answered.unwrap().unwrap().status(), StatusCode::OK);
            assert!(!first.is_finished(), "cap 2: the read is still held");
        }
        drop(held);
        assert_eq!(first.await.unwrap().unwrap().status(), StatusCode::OK);
        if cap == 1 {
            assert_eq!(
                second.await.unwrap().unwrap().status(),
                StatusCode::OK,
                "cap 1: the submission lands once the read is let go"
            );
        }
    }
}

// ── A recorded failure names no URL ────────────────────────────────────
//
// `/status` serves the last failure's text to any client. An HTTP client's
// error names the URL it requested, and a keyed RPC URL carries its key, so
// the failure log keeps the text with every URL taken out.

#[tokio::test]
async fn a_recorded_failure_carries_no_url() {
    use alloy::transports::http::reqwest;
    let e = reqwest::Client::new()
        .get("http://127.0.0.1:1/v3/SECRETKEY")
        .send()
        .await
        .expect_err("nothing listens on port 1");
    let text = e.to_string();
    assert!(
        text.contains("SECRETKEY"),
        "the client's error names its URL: {text}"
    );
    let log = FailureLog::default();
    log.record(
        &[1],
        format!("on-chain submission failed (transient): {text}"),
    )
    .await;
    log.record_claims(
        1,
        format!("prove failed: {text}; see HTTPS://rpc.example/key/ABC"),
    )
    .await;
    let (_, last) = log.snapshot().await;
    let (_, claim) = log.claims_snapshot().await;
    let (_, op) = log.dropped_ops().await.remove(0);
    for recorded in [last.unwrap(), claim.unwrap(), op] {
        for forbidden in [
            "SECRETKEY",
            "127.0.0.1",
            "http://",
            "HTTPS://",
            "ABC",
            "rpc.example",
        ] {
            assert!(!recorded.contains(forbidden), "{forbidden} in {recorded}");
        }
        assert!(recorded.contains("failed"), "the reason stays: {recorded}");
    }
}

/// A resolve of `process_id` listing nothing, signed by no one: it never
/// applies, and anyone may submit one free.
fn never_applying_resolve(process_id: B256, n: u8) -> PendingOp {
    PendingOp {
        id: 200 + n as u64,
        key: B256::with_last_byte(200 + n),
        op: KernelOp::Resolve {
            process_id,
            running_total: alloy_primitives::U256::ZERO,
            commitments: vec![],
            buyer_sig: Signature {
                r: B256::ZERO,
                s: B256::ZERO,
                v: 27,
            },
        },
        deferred_since: None,
        behind: Vec::new(),
    }
}

#[tokio::test]
async fn an_operation_that_never_applies_does_not_cut_an_honest_window_short() {
    // The model's adversary trace: f, naming P, deferred one tick before
    // the honest a on P; drained and deferred again together, they share a
    // group. At f's window a stays, until its own window ends.
    let (_, process_id) = canonical_ids();
    let honest = pend(canonical_ops())[2].clone();
    let t0 = std::time::Instant::now();

    let mp = mempool().with_defer_window(WINDOW);
    assert!(mp
        .defer(vec![never_applying_resolve(process_id, 1)], t0)
        .await
        .is_empty());
    let f = mp.drain_up_to(10).await;
    assert!(mp
        .defer(vec![f[0].clone(), honest.clone()], t0 + secs(1))
        .await
        .is_empty());
    let expired = mp.expire_deferred(t0 + WINDOW).await;
    assert_eq!(
        expired.iter().map(|(p, _)| p.id).collect::<Vec<_>>(),
        vec![201]
    );
    assert_eq!(mp.len().await, 1, "the honest operation keeps its window");
    let expired = mp.expire_deferred(t0 + secs(1) + WINDOW).await;
    assert_eq!(
        expired.iter().map(|(p, _)| p.id).collect::<Vec<_>>(),
        vec![honest.id]
    );

    // At deferral: f's window ends as the two are deferred again together.
    let mp = mempool().with_defer_window(WINDOW);
    assert!(mp
        .defer(vec![never_applying_resolve(process_id, 1)], t0)
        .await
        .is_empty());
    let f = mp.drain_up_to(10).await;
    assert!(mp
        .defer(vec![f[0].clone(), honest.clone()], t0 + secs(1))
        .await
        .is_empty());
    let both = mp.drain_up_to(10).await;
    let expired = mp.defer(both, t0 + WINDOW).await;
    assert_eq!(
        expired.iter().map(|(p, _)| p.id).collect::<Vec<_>>(),
        vec![201]
    );
    assert_eq!(mp.len().await, 1);
}

// ── A sub-order filtered behind an earlier sub-order rides behind it ───
//
// The root landed; a second order's funding could not be read, so it is
// deferred; a third order of the same process carries a cumulative value
// that counts the second's payment, so it applies only after it and follows
// it — though it names only the process, never the second's order. It is
// dead-lettered with the second; an order of the same process that does not
// need the second keeps its own window.

#[tokio::test]
async fn a_sub_order_filtered_behind_a_deferred_sub_order_is_dead_lettered_with_it() {
    let (root_op, sub_op, root, sub, process_id, _) = two_order_process();
    let landed = landed_after(vec![root_op]);
    let domain = domain_separator(CHAIN_ID, CORE);
    let buyer_key = make_signing_key(BUYER_KEY);
    let seller_key = make_signing_key(SELLER1_KEY);
    let order = |c: &Commitment| KernelOp::Commit {
        commitment: c.clone(),
        buyer_sig: sign_commitment(c, &domain, &buyer_key),
        seller_sig: sign_commitment(c, &domain, &seller_key),
    };
    let payment = alloy_primitives::U256::from(5u64);
    // The third order, after the second.
    let third = Commitment {
        process_id,
        payment,
        running_total: sub.running_total + payment,
        salt: sub.salt + alloy_primitives::U256::from(1u64),
        ..sub.clone()
    };
    // An order of the same process that extends the root directly: it does
    // not need the second.
    let beside = Commitment {
        process_id,
        payment,
        running_total: root.payment + payment,
        salt: sub.salt + alloy_primitives::U256::from(2u64),
        ..sub.clone()
    };
    let ops = pend(vec![sub_op, order(&third), order(&beside)]);
    let (second, third_op, beside_op) = (ops[0].clone(), ops[1].clone(), ops[2].clone());

    let t0 = std::time::Instant::now();
    let mp = mempool().with_defer_window(WINDOW);
    // Tick one: the second's funding could not be read; it is deferred.
    assert!(mp.defer(vec![second.clone()], t0).await.is_empty());
    let second = mp.drain_up_to(10).await.remove(0);
    // Tick two: still unread; the third arrives and follows it, as the
    // relay's formation wires it.
    let Refiltered {
        kept,
        follow,
        dropped,
        ..
    } = mp.refilter_behind_deferred(
        1000,
        &landed,
        vec![third_op.clone()],
        std::slice::from_ref(&second),
    );
    assert!(kept.is_empty(), "{kept:?}");
    assert!(dropped.is_empty(), "{dropped:?}");
    assert_eq!(
        follow.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![third_op.id]
    );
    assert_eq!(
        follow[0].behind,
        vec![second.key],
        "the third rides behind the second"
    );
    // The order beside applies without the second: it is kept, behind nothing.
    let Refiltered {
        kept,
        follow: follow_beside,
        ..
    } = mp.refilter_behind_deferred(
        1000,
        &landed,
        vec![beside_op.clone()],
        std::slice::from_ref(&second),
    );
    assert_eq!(
        kept.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![beside_op.id]
    );
    assert!(follow_beside.is_empty());
    assert!(
        kept[0].behind.is_empty(),
        "an independent order is marked behind nothing"
    );

    let mut tick = vec![second.clone()];
    tick.extend(follow);
    assert!(mp.defer(tick, t0 + secs(1)).await.is_empty());
    // At the second's window, the third goes with it.
    let expired = mp.expire_deferred(t0 + WINDOW).await;
    assert_eq!(
        expired.iter().map(|(p, _)| p.id).collect::<Vec<_>>(),
        vec![second.id, third_op.id]
    );
    assert_eq!(mp.len().await, 0);
}

// ── Marking what follows a deferred commit is bounded per tick ─────────
//
// A deferred commit can carry a drain's worth of operations behind it, and
// anyone can renew that every tick. Only a commit is a candidate (only a
// commit creates a process, an order or a cumulative step); the re-runs of
// the filter are capped (`MAX_DEPENDENCY_RERUNS`), a group past the cap
// marked conservatively; each re-run reads the group's slice of the landed
// state, never the whole of it. The bound is held by the count of re-runs.

/// `landed` with `n` processes and orders of other processes beside it.
fn padded(mut landed: KernelStateSnapshot, n: u32) -> KernelStateSnapshot {
    for i in 0..n {
        let process = keccak256(i.to_be_bytes());
        let order = keccak256((i as u64 + (1u64 << 40)).to_be_bytes());
        landed.processes.push((
            process,
            ProcessState {
                root_buyer: Address::repeat_byte(1),
                token: Address::repeat_byte(2),
                running_total: alloy_primitives::U256::from(1u64),
                active_order_count: 1,
            },
        ));
        landed.order_status.push((order, 1));
    }
    landed
}

/// The marking of `valid` behind the one `deferred` operation. Its cost is
/// held by the count of filter re-runs it reports (`reruns`, capped at
/// `MAX_DEPENDENCY_RERUNS`), never by a clock: a wall-time ceiling loose
/// enough for a shared runner is one no regression reaches.
fn marking(
    landed: &KernelStateSnapshot,
    valid: Vec<PendingOp>,
    deferred: &PendingOp,
) -> Refiltered {
    mempool().refilter_behind_deferred(1000, landed, valid, std::slice::from_ref(deferred))
}

#[test]
fn an_unread_root_with_99_attestations_behind_it_is_marked_in_one_run() {
    let ops = canonical_ops();
    let root = pend(vec![ops[0].clone()]).remove(0);
    let attests: Vec<PendingOp> = (0..99u8)
        .map(|i| PendingOp {
            id: 1000 + i as u64,
            key: keccak256([7, i]),
            op: ops[2].clone(),
            deferred_since: None,
            behind: Vec::new(),
        })
        .collect();
    let landed = padded(empty_snapshot(), 500);
    let r = marking(&landed, attests, &root);
    assert_eq!(r.follow.len(), 99, "{:?}", r.dropped);
    assert!(r.follow.iter().all(|p| p.behind == vec![root.key]));
    assert_eq!(r.reruns, 1, "only the commit is a candidate");
}

#[test]
fn a_chain_of_99_sub_orders_behind_an_unread_one_is_marked_within_the_cap() {
    let (root_op, sub_op, _, sub, _, _) = two_order_process();
    let domain = domain_separator(CHAIN_ID, CORE);
    let buyer_key = make_signing_key(BUYER_KEY);
    let seller_key = make_signing_key(SELLER1_KEY);
    let payment = alloy_primitives::U256::from(1u64);
    let mut chain = Vec::new();
    let mut prev = sub.clone();
    for i in 0..98u64 {
        let next = Commitment {
            payment,
            running_total: prev.running_total + payment,
            salt: sub.salt + alloy_primitives::U256::from(10 + i),
            ..sub.clone()
        };
        chain.push(KernelOp::Commit {
            commitment: next.clone(),
            buyer_sig: sign_commitment(&next, &domain, &buyer_key),
            seller_sig: sign_commitment(&next, &domain, &seller_key),
        });
        prev = next;
    }
    let second = pend(vec![sub_op]).remove(0);
    let follow: Vec<PendingOp> = chain
        .into_iter()
        .enumerate()
        .map(|(i, op)| PendingOp {
            id: 2000 + i as u64,
            key: keccak256([8, i as u8]),
            op,
            deferred_since: None,
            behind: Vec::new(),
        })
        .collect();
    let landed = padded(landed_after(vec![root_op]), 500);
    let r = marking(&landed, follow, &second);
    assert_eq!(r.follow.len(), 98, "{:?}", r.dropped);
    assert!(
        r.reruns <= figaro_sequencer::mempool::MAX_DEPENDENCY_RERUNS,
        "{} re-runs",
        r.reruns
    );
    // Every one of the chain rides behind the unread second order.
    assert!(r.follow.iter().all(|p| p.behind.contains(&second.key)));
    // 99 candidates pass the cap: the group is marked conservatively, with no
    // re-run, each link behind the unread second and every earlier link.
    assert_eq!(r.reruns, 0, "the fallback runs no filter");
    let tenth = r
        .follow
        .iter()
        .find(|p| p.key == keccak256([8, 10u8]))
        .expect("the tenth link follows");
    let marked: std::collections::HashSet<B256> = tenth.behind.iter().copied().collect();
    let expected: std::collections::HashSet<B256> = std::iter::once(second.key)
        .chain((0..10u8).map(|j| keccak256([8, j])))
        .collect();
    assert_eq!(marked, expected);
    assert_eq!(tenth.behind.len(), expected.len(), "no key twice");
}

/// A buffer the test's tracing subscriber writes every log line into.
#[derive(Clone, Default)]
struct LogSink(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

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

/// A body the relay cannot read as an operation is refused with serde's
/// reason, which may quote a value from the body: the reason goes to the
/// sender, and the log carries the status alone. An attestation whose
/// witness is any shape but the struct of two fields is such a body, a
/// tagged `HashOnly` and a `Plaintext` carrying a spec and content among
/// them: refused at the door, and the content a sender put in it never
/// reaches the relay's logs.
#[tokio::test]
async fn an_attestation_in_another_witness_shape_is_refused_without_logging_its_values() {
    const MARKER: &str = "attpriv-the-parties-own-data";
    let sink = LogSink::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(sink.clone())
        .with_max_level(tracing::Level::TRACE)
        .with_ansi(false)
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);

    let attest = canonical_ops()[2].clone();
    let clause_data_hash = match &attest {
        KernelOp::AttestAsBuyer { proof, .. } => proof.clause_data_hash,
        other => panic!("canonical ops[2] is the buyer's attestation, got {other:?}"),
    };
    let app = api::router(test_app_state(), ApiConfig::default());
    for (shape, proof) in [
        (
            "HashOnly",
            serde_json::json!({ "HashOnly": {
                "clause_data_hash": clause_data_hash,
                "inclusion_proof": [],
                "note": MARKER,
            } }),
        ),
        (
            "Plaintext",
            serde_json::json!({ "Plaintext": {
                "spec_json": r#"{"clauseId":"attpriv-note","version":1,"title":"Note","description":"A free note.","fields":[{"name":"note","type":"string","required":true}],"stages":{}}"#,
                "content_json": MARKER,
                "clause_data": MARKER,
                "inclusion_proof": [],
                "content_kind": MARKER,
            } }),
        ),
    ] {
        let mut body = serde_json::json!({ "operation": attest });
        body["operation"]["AttestAsBuyer"]["proof"] = proof;
        let req = Request::builder()
            .method("POST")
            .uri("/submit")
            .header("content-type", "application/json")
            .body(Body::from(serde_json::to_vec(&body).unwrap()))
            .unwrap();
        let response = app
            .clone()
            .oneshot(from_ip(req, [10, 0, 0, 10]))
            .await
            .unwrap();
        let status = response.status();
        let text = String::from_utf8_lossy(
            &axum::body::to_bytes(response.into_body(), 1 << 16)
                .await
                .unwrap(),
        )
        .to_string();
        assert!(status.is_client_error(), "{shape}: {status} {text}");
    }

    let logs = String::from_utf8(sink.0.lock().unwrap().clone()).unwrap();
    assert_eq!(
        logs.matches("payload rejected").count(),
        2,
        "each refusal is logged: {logs}"
    );
    assert!(
        !logs.contains(MARKER),
        "the log quotes a value from the body: {logs}"
    );
    assert!(
        !logs.contains("attpriv-note"),
        "the log quotes the spec the body carried: {logs}"
    );
}

// ── A resolve authorized by the buyer's wallet code ───────────────

/// The SDK's wire for the second form (`SequencerClient.submitResolveByWalletCode`):
/// the authorization rides as a hex string.
fn wallet_code_resolve_from_the_wire(
    process_id: B256,
    value: alloy_primitives::U256,
    commitments: &[Commitment],
) -> KernelOp {
    serde_json::from_value(serde_json::json!({
        "ResolveByWalletCode": {
            "process_id": process_id,
            "running_total": value,
            "commitments": commitments,
            "authorization": "0x677561726469616e2d617070726f76616c",
        }
    }))
    .expect("the wire form deserializes")
}

#[tokio::test]
async fn a_wallet_code_resolve_is_admitted_from_the_wire_and_replays_to_the_same_root() {
    use figaro_kernel::kernel::apply_operations;
    use figaro_kernel::operation_stream::{decode_operation_stream, encode_operation_stream};
    let (root_op, sub_op, root, sub, process_id, _resolve_sig) = two_order_process();
    let resolve = wallet_code_resolve_from_the_wire(
        process_id,
        sub.running_total,
        &[root.clone(), sub.clone()],
    );
    let KernelOp::ResolveByWalletCode { authorization, .. } = &resolve else {
        panic!("the wallet-code form")
    };
    assert_eq!(authorization.as_ref(), b"guardian-approval");
    assert!(
        mempool().submit(resolve.clone()).await.is_ok(),
        "admitted: the bytes are the buyer's code's to judge"
    );
    let input = BatchInput {
        chain_id: CHAIN_ID,
        verifying_contract: CORE,
        block_timestamp: 1000,
        operations: vec![root_op, sub_op, resolve],
        prev_state: empty_snapshot(),
        usage_claims: vec![],
        usage_period: 0,
    };
    let (pv, positions, events, _) =
        apply_batch_with_state(&input).expect("the wallet-code resolve applies");
    let stream = encode_operation_stream(&input.operations, &[]);
    assert_eq!(pv.operations_hash, keccak256(&stream));
    let (operations, _, _) = decode_operation_stream(&stream).expect("decodes");
    let mut state = KernelState::from_snapshot(&input.prev_state);
    apply_operations(
        &mut state,
        input.chain_id,
        input.verifying_contract,
        input.block_timestamp,
        &operations,
    )
    .expect("the replay applies");
    assert_eq!(
        state.compute_root(),
        pv.new_state_root,
        "the replay lands on the committed root"
    );
    // The relay's own plan (`submitter::settle_plan`) decodes the stream the
    // batch publishes and counts the check of the buyer's code with the
    // wallet's execution: the items of the decoded resolve count one check,
    // and the plan is the estimate of exactly those items.
    let public_values = pv.abi_encode();
    let plan =
        figaro_sequencer::submitter::settle_plan(&positions, &events, &public_values, 356, &stream)
            .expect("the relay plans the batch");
    let items = SettleItems::of(&positions, &events).with_stream(stream.len(), &operations, 0);
    assert_eq!(items.stream_wallet_code_checks, 1);
    assert_eq!(items.stream_resolutions, 1);
    let calldata = settle_calldata(&positions, &events, &public_values, 356, &stream);
    assert_eq!(plan, gas::settle_gas_estimate(&calldata, items));
}

#[tokio::test]
async fn mempool_refuses_a_wallet_code_authorization_longer_than_the_relay_plans() {
    let (_, _, root, _, process_id, _) = two_order_process();
    let op = KernelOp::ResolveByWalletCode {
        process_id,
        running_total: root.payment,
        commitments: vec![root],
        authorization: alloy_primitives::Bytes::from(vec![
            1u8;
            gas::MAX_WALLET_AUTHORIZATION_BYTES + 1
        ]),
    };
    match mempool().submit(op).await {
        Err(SubmitError::Invalid(why)) => assert!(why.contains("longer than"), "{why}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn the_relay_asks_the_buyers_code_the_verifiers_question() {
    use figaro_sequencer::submitter::wallet_code_question;
    let (_, _, root, sub, process_id, _) = two_order_process();
    let op = wallet_code_resolve_from_the_wire(
        process_id,
        sub.running_total,
        &[root.clone(), sub.clone()],
    );
    let verifier = Address::repeat_byte(0x77);
    let (buyer, digest, bytes) =
        wallet_code_question(CHAIN_ID, verifier, &op).expect("a wallet-code resolve");
    assert_eq!(buyer, root.buyer, "the listed orders' buyer");
    // The digest, computed outside Rust with Foundry's `cast` from the type
    // strings: the domain is `keccak256(abi.encode(keccak256("EIP712Domain(string
    // name,string version,uint256 chainId,address verifyingContract)"),
    // keccak256("FigaroCore"), keccak256("3"), 31337, 0x7777…7777))` =
    // 0x4943f477…6e4ef9; the struct is `keccak256(abi.encode(keccak256(
    // "ResolveProcess(bytes32 processId,uint256 runningTotal)"), processId,
    // 100 ether + 7))` = 0xdf3d89d3…9fad2b, with the fixture's process id
    // 0xb5d3b8fe…ea4671 and the listed payments' sum, 100 ether and 7 wei;
    // then `keccak256(0x1901 ‖ domain ‖ struct)`.
    assert_eq!(
        process_id,
        "0xb5d3b8fec86004e125df7ca684c5cfc0e4dbf49d73118aa108661f60bcea4671"
            .parse::<B256>()
            .unwrap(),
        "the fixture's process id the digest was computed for"
    );
    assert_eq!(
        root.payment + sub.payment,
        alloy_primitives::U256::from(100_000_000_000_000_000_007u128),
        "the listed payments' sum the digest was computed for"
    );
    assert_eq!(
        digest,
        "0xe21d3e515c57b12bb3187f870f4a6f85271080cea039a7f4be1a9844ba2bbd53"
            .parse::<B256>()
            .unwrap(),
        "ResolveProcess over the listed payments, under the verifier's domain"
    );
    assert_eq!(bytes.as_ref(), b"guardian-approval");
    assert!(wallet_code_question(
        CHAIN_ID,
        verifier,
        &build_canonical_batch_input().operations[0]
    )
    .is_none());
}

/// A wallet's code can answer yes to the relay's eth_call and no in the
/// transaction (branching on `tx.origin`, `gasleft()` or a block field), so
/// the re-ask names nobody. The batch's wallet-code resolves are then
/// dead-lettered alone, their buyers counted by the adversarial signal, and
/// every other party's operation re-queued.
#[test]
fn an_unnamed_refusal_dead_letters_the_wallet_code_resolves_alone() {
    use figaro_sequencer::submitter::classify_deterministic_revert;
    let (_, _, root, sub, process_id, _) = two_order_process();
    let resolve = PendingOp {
        id: 90,
        key: B256::with_last_byte(90),
        op: wallet_code_resolve_from_the_wire(
            process_id,
            sub.running_total,
            &[root.clone(), sub.clone()],
        ),
        deferred_since: None,
        behind: Vec::new(),
    };
    let other_partys_commit = commit_from(&root, 91, 10);
    // The re-reads name no revoker, and the re-ask (an eth_call) answers yes.
    let verdict = classify_deterministic_revert(
        &[],
        vec![other_partys_commit, resolve],
        vec![],
        vec![],
        vec![],
    );
    assert!(verdict.isolate.is_empty(), "a batch carrying a wallet-code resolve dead-letters that resolve alone on an unnamed refusal");
    assert_eq!(
        verdict.requeue.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![91],
        "the other party's commit is re-queued"
    );
    assert_eq!(verdict.dead.len(), 1);
    assert_eq!(
        verdict.dead[0].0.id, 90,
        "the wallet-code resolve alone is dead-lettered"
    );
    assert_eq!(
        verdict.dead[0].2,
        Some(root.buyer),
        "its buyer is counted by the adversarial signal"
    );

    // A batch with no wallet-code operation dead-letters nothing on an
    // unnamed refusal: every operation goes to the isolation, which tries it
    // in smaller batches until the one that reverts alone is found
    // (`Mempool::isolate`; the relay's run against the chain double is
    // `submitter::tests::an_unnamed_revert_dead_letters_the_offender_alone_and_every_honest_operation_lands`).
    let verdict = classify_deterministic_revert(
        &[],
        vec![commit_from(&root, 92, 10), commit_from(&root, 93, 10)],
        vec![],
        vec![commit_from(&root, 94, 10)],
        vec![],
    );
    assert!(
        verdict.dead.is_empty(),
        "no operation is dead-lettered for a revert nobody was named for"
    );
    assert!(verdict.requeue.is_empty());
    assert_eq!(
        verdict.isolate.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![92, 93, 94],
        "the unread wallet too"
    );
}

// ── The isolation of a batch refused naming nobody ─────────────────────

/// A commit whose funding re-read failed after the refusal keeps its place in
/// the batch's order, ahead of the sub-order built on it: halved in that
/// order, the sub-order is never tried before its commit. The re-queue of the
/// wallet-code arm keeps the order too.
#[test]
fn what_the_refusal_leaves_to_retry_keeps_the_batch_s_order() {
    use figaro_sequencer::submitter::classify_deterministic_revert;
    let (_, _, root, sub, process_id, _) = two_order_process();
    let commit = commit_from(&root, 1, 1);
    let built_on_it = sub_order_of(&commit, 2);
    let other = commit_from(&root, 3, 1);
    let order = vec![commit.key, built_on_it.key, other.key];
    let ids = |v: &[PendingOp]| v.iter().map(|p| p.id).collect::<Vec<_>>();

    // The commit's funding could not be read again; nobody is named.
    let verdict = classify_deterministic_revert(
        &order,
        vec![built_on_it.clone(), other.clone()],
        vec![],
        vec![commit.clone()],
        vec![],
    );
    assert_eq!(
        ids(&verdict.isolate),
        vec![1, 2, 3],
        "the commit ahead of what was built on it"
    );

    // With a wallet-code operation in the batch, the rest re-queue in order.
    let resolve = PendingOp {
        id: 4,
        key: B256::with_last_byte(4),
        op: wallet_code_resolve_from_the_wire(
            process_id,
            sub.running_total,
            &[root.clone(), sub.clone()],
        ),
        deferred_since: None,
        behind: Vec::new(),
    };
    let order = vec![commit.key, built_on_it.key, resolve.key, other.key];
    let verdict = classify_deterministic_revert(
        &order,
        vec![built_on_it, resolve, other],
        vec![],
        vec![commit],
        vec![],
    );
    assert_eq!(ids(&verdict.requeue), vec![1, 2, 3]);
}

/// The isolation in progress is visible: the operations waiting in it are
/// counted apart (`/status` reports them as `isolating_ops`), and among the
/// pending operations.
#[tokio::test]
async fn the_operations_waiting_in_the_isolation_are_counted() {
    let mp = queued_commits(1..=4).await;
    let batch = mp.drain_up_to(100).await;
    assert_eq!(mp.isolating_len().await, 0);
    assert!(mp.isolate(batch).await.is_empty());
    assert_eq!(mp.isolating_len().await, 4, "both halves wait");
    assert_eq!(mp.len().await, 4);
    mp.drain_up_to(100).await;
    assert_eq!(
        mp.isolating_len().await,
        2,
        "the half in flight is not counted"
    );
}

/// A set the isolation drains can leave it without landing (given back when
/// the tick's gas budget cuts it) and join a fresh refused batch with a fresh
/// budget. Past `MAX_ISOLATION_ROUNDS` such rounds the operation is
/// dead-lettered, so no operation re-enters the isolation forever.
#[tokio::test]
async fn an_operation_enters_the_isolation_from_at_most_max_isolation_rounds_batches() {
    use figaro_sequencer::mempool::MAX_ISOLATION_ROUNDS;
    let mp = queued_commits(1..=2).await;
    for round in 1..=MAX_ISOLATION_ROUNDS {
        let batch = mp.drain_up_to(100).await;
        assert_eq!(batch.len(), 2, "round {round}: a fresh batch of both");
        assert!(
            mp.isolate(batch).await.is_empty(),
            "round {round}: split, none dead-lettered"
        );
        // Each half drained on its own tick, and given back on that tick by
        // the gas budget's cut.
        for _ in 0..2 {
            let half = mp.drain_up_to(100).await;
            assert_eq!(half.len(), 1, "round {round}: one half alone");
            mp.give_back(half).await;
        }
    }
    let batch = mp.drain_up_to(100).await;
    let dead = mp.isolate(batch).await;
    assert_eq!(dead.len(), 2, "both past the rounds");
    for (_, why) in &dead {
        assert!(why.contains("refused batches without landing"), "{why}");
    }
    assert_eq!(mp.len().await, 0);
}

/// A refused batch that carried claims and no operation names nobody: its
/// claims are dropped with the chain's refusal, never with a reason that
/// blames a party's wallet code. A batch whose re-reads named a party drops
/// its claims for that party's cause: a revoked approval, or a party's
/// wallet code.
#[test]
fn a_refused_batch_of_claims_alone_is_dropped_with_the_chain_s_refusal() {
    use figaro_sequencer::submitter::classify_deterministic_revert;
    let refusal = "settleBatch mined but REVERTED: 0xabc";
    let verdict = classify_deterministic_revert(&[], vec![], vec![], vec![], vec![]);
    assert!(!verdict.named());
    assert_eq!(verdict.claims_reason(false, refusal), refusal);
    assert_eq!(
        verdict.claims_reason(true, refusal),
        refusal,
        "nobody named: the chain's refusal, whatever the caller passes"
    );

    let (_, _, root, _, _, _) = two_order_process();
    let revoked = commit_from(&root, 1, 10);
    let verdict = classify_deterministic_revert(
        &[revoked.key],
        vec![],
        vec![(revoked, "approval revoked".to_string(), root.buyer)],
        vec![],
        vec![],
    );
    assert!(verdict.named(), "the revoker is named");
    assert_eq!(
        verdict.claims_reason(true, refusal),
        "the batch was refused for a revoked approval"
    );
    assert_eq!(
        verdict.claims_reason(false, refusal),
        "the batch was refused by a party's wallet code"
    );
}

/// The batch loop over the mempool alone: each drain is a `settleBatch` call, refused
/// naming nobody when it carries one of `bad`, landed otherwise; a refused
/// one goes to `Mempool::isolate`. Returns the ids landed, the ids
/// dead-lettered with their reasons, and the `settleBatch` calls tried.
async fn isolate_until_empty(mp: &Mempool, bad: &[u64]) -> (Vec<u64>, Vec<(u64, String)>, usize) {
    let (mut landed, mut dead, mut tries) = (Vec::new(), Vec::new(), 0);
    loop {
        let ops = mp.drain_up_to(1000).await;
        if ops.is_empty() {
            break;
        }
        tries += 1;
        assert!(tries <= 1000, "the isolation ends");
        if ops.iter().any(|p| bad.contains(&p.id)) {
            for (op, why) in mp.isolate(ops).await {
                dead.push((op.id, why));
            }
        } else {
            landed.extend(ops.iter().map(|p| p.id));
        }
    }
    landed.sort_unstable();
    dead.sort_unstable_by_key(|(id, _)| *id);
    (landed, dead, tries)
}

async fn queued_commits(ids: impl IntoIterator<Item = u64>) -> Mempool {
    let (_, _, root, _, _, _) = two_order_process();
    let mp = mempool();
    mp.give_back(
        ids.into_iter()
            .map(|id| commit_from(&root, id, 10))
            .collect(),
    )
    .await;
    mp
}

/// Two offenders in a full batch of `MAX_BATCH_OPS` (100): the split budget,
/// ⌈log2 100⌉ + 8 = 15, covers every split they need, so each is
/// dead-lettered alone and the 98 others land, in at most the batch and two
/// `settleBatch` calls per split.
#[tokio::test]
async fn the_split_budget_isolates_two_offenders_in_a_full_batch() {
    let mp = queued_commits(1..=100).await;
    let (landed, dead, tries) = isolate_until_empty(&mp, &[37, 81]).await;
    assert_eq!(
        dead.iter().map(|(id, _)| *id).collect::<Vec<_>>(),
        vec![37, 81]
    );
    for (_, why) in &dead {
        assert!(why.contains("reverts on its own"), "{why}");
    }
    assert_eq!(landed.len(), 98, "every other operation lands");
    assert!(tries <= 2 * 15 + 1, "{tries} settles");
}

/// Past the budget a set refused again is dead-lettered unattributed, with
/// the reason an operator reads on /status: 32 operations that all revert
/// need 31 splits, past the budget of ⌈log2 32⌉ + 8 = 13. The extra work
/// stays bounded: the batch and two `settleBatch` calls per split.
#[tokio::test]
async fn past_the_split_budget_a_refused_set_is_dead_lettered_unattributed_with_the_reason() {
    let mp = queued_commits(1..=32).await;
    let all: Vec<u64> = (1..=32).collect();
    let (landed, dead, tries) = isolate_until_empty(&mp, &all).await;
    assert!(landed.is_empty());
    assert_eq!(dead.len(), 32, "each operation dead-lettered once");
    assert!(
        dead.iter().any(|(_, why)| why.starts_with("ISOLATION CAP")),
        "the budget ran out"
    );
    assert!(
        dead.iter()
            .any(|(_, why)| why.contains("reverts on its own")),
        "some were tried alone first"
    );
    assert!(tries <= 2 * 13 + 1, "{tries} settles");
}

/// The isolation's sets are drained alone, ahead of the queue: an operation
/// queued meanwhile waits, so a refusal of a set names only that set.
#[tokio::test]
async fn an_isolated_set_is_drained_alone_ahead_of_the_queue() {
    let (_, _, root, _, _, _) = two_order_process();
    let mp = queued_commits(1..=4).await;
    let batch = mp.drain_up_to(100).await;
    assert!(
        mp.isolate(batch).await.is_empty(),
        "four operations are split, none dead-lettered"
    );
    mp.give_back(vec![commit_from(&root, 9, 10)]).await;
    let ids = |v: Vec<PendingOp>| v.into_iter().map(|p| p.id).collect::<Vec<_>>();
    assert_eq!(
        ids(mp.drain_up_to(100).await),
        vec![1, 2],
        "the first half alone"
    );
    assert_eq!(
        mp.len().await,
        3,
        "the second half and the queued operation wait"
    );
    assert_eq!(
        ids(mp.drain_up_to(100).await),
        vec![3, 4],
        "then the second half alone"
    );
    assert_eq!(ids(mp.drain_up_to(100).await), vec![9], "then the queue");
}

// ── The capacity filter counts each process under its derived id ──────

/// A sub-order of `root`'s process, under its derived id, with an id of `salt`.
fn sub_order_of(root: &PendingOp, salt: u64) -> PendingOp {
    let KernelOp::Commit {
        commitment: root, ..
    } = &root.op
    else {
        panic!("a root commit")
    };
    let process = derive_commitment_ids(&domain(), root).1;
    let mut sub = commit_from(root, salt, 1);
    if let KernelOp::Commit { commitment, .. } = &mut sub.op {
        commitment.process_id = process;
    }
    sub
}

#[test]
fn the_capacity_filter_counts_two_root_orders_and_their_sub_orders_each_under_its_own_process() {
    // Two root orders and a sub-order of each, in one batch. Each root order
    // opens a process of its own (its id derived from its struct, never the
    // zero the struct carries), and each sub-order is its process's second.
    let base = match &canonical_ops()[0] {
        KernelOp::Commit { commitment, .. } => commitment.clone(),
        other => panic!("canonical ops[0] is the commit, got {other:?}"),
    };
    let root_a = commit_from(&base, 1, 1);
    let root_b = commit_from(&base, 2, 1);
    let sub_a = sub_order_of(&root_a, 11);
    let sub_b = sub_order_of(&root_b, 12);
    let ops = vec![root_a, root_b, sub_a, sub_b];
    let ids = |v: &[PendingOp]| v.iter().map(|p| p.id).collect::<Vec<_>>();

    // One order a process: both roots fit, both sub-orders would be a second.
    let (kept, dropped) = assembler::filter_commits_within_resolve_capacity(
        CHAIN_ID,
        CORE,
        &empty_snapshot(),
        ops.clone(),
        1,
    );
    assert_eq!(
        ids(&kept),
        vec![1, 2],
        "each root order is the first of its own process"
    );
    assert_eq!(
        dropped.iter().map(|(p, _)| p.id).collect::<Vec<_>>(),
        vec![11, 12],
        "each sub-order is its process's second"
    );
    for (_, reason) in &dropped {
        assert!(
            reason.contains("would grow the process to 2 orders, past the 1"),
            "{reason}"
        );
    }

    // Two orders a process: all four fit.
    let (kept, dropped) = assembler::filter_commits_within_resolve_capacity(
        CHAIN_ID,
        CORE,
        &empty_snapshot(),
        ops,
        2,
    );
    assert_eq!(ids(&kept), vec![1, 2, 11, 12]);
    assert!(dropped.is_empty(), "{dropped:?}");
}

// ── The EIP-712 verifying contract is the batch verifier ──────────────

#[test]
fn the_relay_refuses_a_verifying_contract_that_is_not_the_batch_verifier() {
    use figaro_sequencer::submitter::verifying_contract_for;
    let verifier = Address::repeat_byte(0xbb);
    let core = Address::repeat_byte(0xcc);
    assert_eq!(
        verifying_contract_for(verifier, verifier),
        Ok(verifier),
        "the verifier's own domain"
    );
    let refused = verifying_contract_for(verifier, core).unwrap_err();
    assert!(
        refused.contains("FIGARO_CORE_ADDRESS") && refused.contains("BATCH_VERIFIER_ADDRESS"),
        "{refused}"
    );
    assert!(
        verifying_contract_for(verifier, Address::ZERO).is_err(),
        "unset beside a verifier is a refusal too"
    );
    // The prove-only dry run has no verifier: the domain is whatever is set.
    assert_eq!(verifying_contract_for(Address::ZERO, core), Ok(core));
}

// ── Admission refuses what it cannot verify ───────────────────────────

async fn submit_status(app: &axum::Router, op: &KernelOp) -> (StatusCode, serde_json::Value) {
    let res = app.clone().oneshot(submit_request(op)).await.unwrap();
    let status = res.status();
    let body = axum::body::to_bytes(res.into_body(), 1 << 20)
        .await
        .unwrap();
    (
        status,
        serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null),
    )
}

#[tokio::test]
async fn admission_refuses_an_operation_on_a_process_or_order_the_relay_neither_holds_nor_has_queued(
) {
    // Each of these names a process or an order nobody committed: admitted,
    // it would wait out the deferral window in the queue, for free.
    let state = test_app_state();
    let app = api::router(state.clone(), ApiConfig::default());
    let ops = canonical_ops();
    let root = match &ops[0] {
        KernelOp::Commit { commitment, .. } => commitment.clone(),
        other => panic!("canonical ops[0] is the commit, got {other:?}"),
    };
    let process = derive_commitment_ids(&domain(), &root).1;
    let sub = Commitment {
        process_id: process,
        salt: alloy_primitives::U256::from(77u64),
        running_total: root.payment + root.payment,
        ..root.clone()
    };
    for (op, what) in [
        (ops[3].clone(), "resolve"),
        (ops[1].clone(), "seller attestation"),
        (ops[2].clone(), "buyer attestation"),
        (signed_commit(&sub), "sub-order"),
    ] {
        let (status, json) = submit_status(&app, &op).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "a {what} on an unknown process: {json}"
        );
        assert!(
            json["error"]
                .as_str()
                .unwrap()
                .contains("neither holds nor has queued"),
            "{json}"
        );
    }
    assert_eq!(state.mempool.len().await, 0, "nothing was queued");

    // The root commit queued, each is admitted.
    for op in [&ops[0], &ops[1], &ops[2], &ops[3]] {
        let (status, json) = submit_status(&app, op).await;
        assert_eq!(status, StatusCode::OK, "{json}");
    }
    let (status, json) = submit_status(&app, &signed_commit(&sub)).await;
    assert_eq!(status, StatusCode::OK, "{json}");
}

#[tokio::test]
async fn admission_refuses_a_resolve_not_signed_by_the_root_buyer() {
    let state = test_app_state();
    let app = api::router(state.clone(), ApiConfig::default());
    let ops = canonical_ops();
    assert_eq!(submit_status(&app, &ops[0]).await.0, StatusCode::OK);
    let (process_id, running_total, commitments, _) = canonical_resolve();
    let digest = typed_data_hash(&domain(), &resolve_struct_hash(&process_id, &running_total));
    let stranger = KernelOp::Resolve {
        process_id,
        running_total,
        commitments,
        buyer_sig: sign_digest(&make_signing_key(SELLER1_KEY), &digest),
    };
    let (status, json) = submit_status(&app, &stranger).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
    assert!(
        json["error"]
            .as_str()
            .unwrap()
            .contains("not the process's root buyer"),
        "{json}"
    );
    assert_eq!(state.mempool.len().await, 1, "the commit alone");
}

#[tokio::test]
async fn admission_knows_a_process_in_flight_and_one_the_relay_holds() {
    let ops = canonical_ops();
    // In flight: the root commit drained into a batch not yet landed.
    let state = test_app_state();
    let app = api::router(state.clone(), ApiConfig::default());
    assert_eq!(submit_status(&app, &ops[0]).await.0, StatusCode::OK);
    assert_eq!(state.mempool.drain().await.len(), 1);
    let (status, json) = submit_status(&app, &ops[1]).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "an attestation on an order in flight: {json}"
    );
    // Held: the process behind the verifier's root, nothing queued.
    let state = AppState {
        state_mirror: StateMirror::from_snapshot(landed_after(vec![ops[0].clone()])),
        ..test_app_state()
    };
    let app = api::router(state, ApiConfig::default());
    let (status, json) = submit_status(&app, &ops[3]).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "a resolve on a held process: {json}"
    );
}

#[tokio::test]
async fn admission_refuses_a_commit_whose_bonds_it_cannot_read() {
    // The chain cannot be asked: the bonds are unverified, so the commit is
    // refused (retry), never queued, and the answer carries no URL.
    let state = AppState {
        funding: Some(figaro_sequencer::submitter::FundingGate {
            rpc_url: "http://127.0.0.1:1/v2/secret-key".to_string(),
            verifier: CORE,
            chain_id: CHAIN_ID,
        }),
        ..test_app_state()
    };
    let app = api::router(state.clone(), ApiConfig::default());
    let (status, json) = submit_status(&app, &canonical_ops()[0]).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{json}");
    let error = json["error"].as_str().unwrap();
    assert!(error.contains("bonds could not be read"), "{error}");
    assert!(
        !error.contains("secret-key") && !error.contains("127.0.0.1"),
        "{error}"
    );
    assert_eq!(state.mempool.len().await, 0);
}

// ── An attestation authorized by the party's wallet code ──────────

/// The canonical seller attestation (`canonical_ops()[1]`) in the
/// wallet-code form under `role`, carrying `authorization`, as the SDK's
/// wire sends it (`SequencerClient.submitAttestByWalletCode`).
fn wallet_code_attestation(role: &str, authorization: &[u8]) -> KernelOp {
    let role = match role {
        "Seller" => AttesterRole::Seller,
        "Buyer" => AttesterRole::Buyer,
        other => panic!("no role {other}"),
    };
    figaro_prove_test::wallet_code_attestation_of(role, authorization)
}

/// The relay asks the role's party, from the verifier's domain, the
/// `AttestSeller` or `AttestBuyer` digest over the target's ids the verifier
/// derives from the entry's commitment.
#[test]
fn the_relay_asks_the_attesting_party_s_code_the_verifier_s_question() {
    use figaro_sequencer::submitter::wallet_code_question;
    // The digest each role's party is asked, for the canonical attestation
    // under the verifier at 0x7777…7777 on chain 31337: literals computed
    // outside Rust with Foundry's `cast` from the contracts' own type
    // strings (`CommitmentTypes.COMMITMENT_TYPEHASH`, the verifier's
    // `ATTEST_SELLER_TYPEHASH` / `ATTEST_BUYER_TYPEHASH`, the domain
    // `FigaroCore`, version `3`) — the commitment's struct hash, the root
    // digest as its process id, `keccak256(processId ‖ structHash)` as its
    // order hash, then the role's struct and `0x1901 ‖ domain ‖ struct`. The
    // one function the relay derives it with, `attest_digest`, is also held
    // to the SDK's viem digests in `prover/lib/tests/eip712_vectors.rs`.
    let verifier = Address::repeat_byte(0x77);
    for (role, party_of, digest) in [
        (
            "Seller",
            (|c: &Commitment| c.seller) as fn(&Commitment) -> Address,
            SELLER_DIGEST,
        ),
        ("Buyer", |c: &Commitment| c.buyer, BUYER_DIGEST),
    ] {
        let op = wallet_code_attestation(role, b"session-key-approval");
        let KernelOp::AttestByWalletCode { target, .. } = &op else {
            unreachable!()
        };
        let (party, asked, bytes) =
            wallet_code_question(CHAIN_ID, verifier, &op).expect("a wallet-code attestation");
        assert_eq!(party, party_of(target), "the role's party is asked");
        assert_eq!(
            asked,
            digest.parse::<B256>().unwrap(),
            "{role}: the role's digest, under the verifier's domain"
        );
        assert_eq!(bytes.as_ref(), b"session-key-approval");
    }
}

/// The literal digests `the_relay_asks_the_attesting_party_s_code_the_verifier_s_question` holds.
const SELLER_DIGEST: &str = "0x4a04ec544e9f12327b16cac399bb3ced63090f10de89d4269f8cfa87dbe8fbc6";
const BUYER_DIGEST: &str = "0x9107db3e30f9cd2c3b2c6bb894d358006ac6066f7eedf345ae95155f934f020e";

/// The bytes are the party's code's to judge: they are in the identity
/// key, so other bytes for the same attestation are another operation and
/// the same bytes are a duplicate; bytes longer than the relay plans are
/// refused.
#[tokio::test]
async fn a_wallet_code_attestation_s_identity_key_carries_its_bytes() {
    let pool = mempool();
    let first = pool
        .submit(wallet_code_attestation("Seller", b"one"))
        .await
        .expect("admitted");
    assert!(!first.duplicate);
    let again = pool
        .submit(wallet_code_attestation("Seller", b"one"))
        .await
        .expect("admitted");
    assert!(
        again.duplicate && again.id == first.id,
        "the same bytes are a duplicate"
    );
    let other = pool
        .submit(wallet_code_attestation("Seller", b"two"))
        .await
        .expect("admitted");
    assert!(
        !other.duplicate && other.id != first.id,
        "other bytes are another operation"
    );
    let buyer = pool
        .submit(wallet_code_attestation("Buyer", b"one"))
        .await
        .expect("admitted");
    assert!(!buyer.duplicate, "the other role is another operation");
    match pool
        .submit(wallet_code_attestation(
            "Seller",
            &vec![1u8; gas::MAX_WALLET_AUTHORIZATION_BYTES + 1],
        ))
        .await
    {
        Err(SubmitError::Invalid(why)) => assert!(why.contains("longer than"), "{why}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// The gas plan counts each `0x05` entry with the check and the wallet's
/// own execution, and the guest leaves its event out of the attestations.
/// Read through the relay's own plan, `submitter::settle_plan`, on the
/// stream the batch publishes: the stream decodes a wallet-code attestation
/// into a list of its own, which `settle_plan` adds to the items the decoded
/// operations give. The baseline below is the same calldata and the items
/// of the decoded operations alone; the plan is above it by the entry's
/// cost, worked by hand: `SETTLE_GAS_PER_STREAM_WALLET_CODE_ATTESTATION`
/// 24,000 + `WALLET_CODE_EXECUTION_GAS` 500,000 = 524,000.
#[test]
fn the_plan_counts_a_wallet_code_attestation_entry() {
    use figaro_kernel::operation_stream::{decode_operation_stream, encode_operation_stream};
    use figaro_sequencer::submitter::settle_plan;
    let mut ops = canonical_ops();
    ops[1] = wallet_code_attestation("Seller", b"session-key-approval");
    let input = BatchInput {
        chain_id: CHAIN_ID,
        verifying_contract: CORE,
        block_timestamp: 1000,
        operations: ops,
        prev_state: empty_snapshot(),
        usage_claims: vec![],
        usage_period: 0,
    };
    let (pv, positions, events, _) = apply_batch_with_state(&input).expect("the batch applies");
    assert_eq!(
        events.attestations.len(),
        1,
        "the buyer's signed attestation alone is in public value 5"
    );
    let stream = encode_operation_stream(&input.operations, &[]);
    let (decoded, wallet_code, claims) = decode_operation_stream(&stream).expect("decodes");
    assert_eq!(wallet_code.len(), 1, "one 0x05 entry");
    let public_values = pv.abi_encode();
    let proof_len = 356;
    let plan = settle_plan(&positions, &events, &public_values, proof_len, &stream)
        .expect("the relay plans the batch");
    let calldata = settle_calldata(&positions, &events, &public_values, proof_len, &stream);
    let baseline = gas::settle_gas_estimate(
        &calldata,
        SettleItems::of(&positions, &events).with_stream(stream.len(), &decoded, claims.len()),
    );
    assert_eq!(
        plan - baseline,
        524_000,
        "24,000 for the entry + 500,000 for the wallet's code"
    );
}

/// Nobody named after a refused batch: a wallet-code attestation is
/// dead-lettered alone, as a wallet-code resolve is (its code can still burn
/// the call's gas), and the attesting party is counted by the adversarial
/// signal.
#[test]
fn an_unnamed_refusal_dead_letters_a_wallet_code_attestation_and_names_its_party() {
    use figaro_sequencer::submitter::classify_deterministic_revert;
    let op = wallet_code_attestation("Seller", b"session-key-approval");
    let KernelOp::AttestByWalletCode { target, .. } = &op else {
        unreachable!()
    };
    let seller = target.seller;
    let attestation = PendingOp {
        id: 80,
        key: B256::with_last_byte(80),
        op,
        deferred_since: None,
        behind: Vec::new(),
    };
    let (_, _, root, _, _, _) = two_order_process();
    let verdict = classify_deterministic_revert(
        &[],
        vec![commit_from(&root, 81, 10), attestation],
        vec![],
        vec![],
        vec![],
    );
    assert!(verdict.isolate.is_empty());
    assert_eq!(
        verdict.requeue.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![81]
    );
    assert_eq!(verdict.dead.len(), 1);
    assert_eq!(
        (verdict.dead[0].0.id, verdict.dead[0].2),
        (80, Some(seller)),
        "the attesting party is named"
    );
}
