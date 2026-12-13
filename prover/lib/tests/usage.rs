/// The designer-reward usage bridge, guest side.
///
/// The counter's direct path requires `FigaroCore.orderStatus == RESOLVED`,
/// which a batch-resolved process never acquires. These tests cover what the
/// guest must prove so batched trade is counted anyway: that the order really
/// resolved; that a claim naming a process design is made through the
/// process's FIRST order (signed `processId` zero) and that the order's
/// signed fingerprint (`checkoutHash`) holds the provenance leaf naming that
/// process design; and that the batch gives each (process, seller) once.
///
/// Only process designs earn. A claim through any other order names no
/// process design: the counter counts it under the attribution it stored.
/// Counting once ever, across batches and across the direct path, and every
/// gate the guest cannot see (seasoning, stakes, the period) are the
/// counter's: the guest keeps no usage state, and a claim moves no state root.
///
/// Every batch runs through both entries of the rules (`common::run_both`:
/// the relay's native run and the guest's `apply_guest`).
use alloy_primitives::{address, b256, keccak256, Address, B256, U256};
use k256::ecdsa::SigningKey;

use figaro_kernel::eip712::*;
use figaro_kernel::kernel::{
    apply_guest, compute_usage_accrual_hash, derive_commitment_ids, guest_input,
    PROVENANCE_LEAF_KEY,
};
use figaro_kernel::types::*;

mod common;
use common::{
    empty_snapshot, key_address as address_of, make_signing_key, run_both, run_both_with_state,
    sign_digest, BUYER_KEY, CHAIN_ID, CORE, SELLER1, SELLER1_KEY, TOKEN,
};

/// A second buyer and a second seller of this file's own (the parity keys'
/// second seller is `0x5E12`; these differ on purpose, any key serves).
const BUYER2_KEY: u64 = 0xB0C;
const SELLER2_KEY: u64 = 0x5E22;

const PERIOD: u8 = 0;

/// The process id the guest derives for an order, under the batch domain.
fn pid(order: &Commitment) -> B256 {
    derive_commitment_ids(&domain_separator(CHAIN_ID, CORE), order).1
}

/// The reserved provenance leaf's key — a constant of the agreement
/// format, never a clause key.
fn provenance_key() -> B256 {
    keccak256(b"figaro-agreement-provenance")
}

/// A leaf of the agreement format, `keccak256(keccak256(key ‖ data_hash))`.
/// A single-clause agreement's root is its one leaf, so every inclusion proof
/// over such a root is empty.
fn format_leaf(leaf_key: &B256, clause_data_hash: &B256) -> B256 {
    let mut preimage = [0u8; 64];
    preimage[..32].copy_from_slice(leaf_key.as_slice());
    preimage[32..].copy_from_slice(clause_data_hash.as_slice());
    keccak256(keccak256(preimage))
}

/// The provenance leaf's canonical JSON, reproduced from both keys —
/// mirroring `UsageCounter._toLowerHexString` and the guest's own
/// reproduction. Written independently here so a change to either side
/// shows up as a failure rather than agreeing with itself.
fn provenance_leaf_data_hash(agreement_hash: &B256, process_design: &B256) -> B256 {
    let hex = |w: &B256| -> String { w.iter().map(|b| format!("{b:02x}")).collect() };
    keccak256(
        format!(
            "{{\"agreementHash\":\"0x{}\",\"processDesignHash\":\"0x{}\"}}",
            hex(agreement_hash),
            hex(process_design)
        )
        .as_bytes(),
    )
}

/// `keccak256` of the two words, smaller first — the sorted-pair node.
fn sorted_pair(a: B256, b: B256) -> B256 {
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    let mut pair = [0u8; 64];
    pair[..32].copy_from_slice(lo.as_slice());
    pair[32..].copy_from_slice(hi.as_slice());
    keccak256(pair)
}

fn agreement() -> B256 {
    keccak256(b"an-agreement")
}

fn process_design() -> B256 {
    keccak256(b"a-process-design")
}

/// A signed fingerprint whose agreement holds two leaves: a clause, and the
/// provenance leaf naming `agreement()` and `process_design()`. Returns the
/// root and the provenance leaf's proof (the clause's leaf).
fn checkout_with_provenance() -> (B256, Vec<B256>) {
    let clause = format_leaf(&keccak256(b"a-clause-key"), &keccak256(b"clause-bytes"));
    let provenance = format_leaf(
        &provenance_key(),
        &provenance_leaf_data_hash(&agreement(), &process_design()),
    );
    (sorted_pair(clause, provenance), vec![clause])
}

/// One process of one buyer: an order per seller in `seller_keys`, in that
/// order, each of payment 100 under `checkout_hash`, then one resolve of the
/// whole. The first order is the process's first (signed `processId` zero),
/// salted `salt`; the others name its process id.
fn settled_process_under(
    buyer_key: &SigningKey,
    seller_keys: &[&SigningKey],
    checkout_hash: B256,
    salt: u64,
) -> (Vec<Commitment>, Vec<KernelOp>) {
    let domain = domain_separator(CHAIN_ID, CORE);
    let mut process_id = B256::ZERO;
    let mut orders = Vec::new();
    let mut ops = Vec::new();
    for (i, seller_key) in seller_keys.iter().enumerate() {
        let order = Commitment {
            process_id: if i == 0 { B256::ZERO } else { process_id },
            buyer: address_of(buyer_key),
            seller: address_of(seller_key),
            token: TOKEN,
            payment: U256::from(100u64),
            running_total: U256::from(100u64 * (i as u64 + 1)),
            checkout_hash,
            salt: U256::from(salt + ((i as u64) << 32)),
            commit_deadline: U256::from(2000u64),
        };
        let digest = typed_data_hash(&domain, &commitment_struct_hash(&order));
        if i == 0 {
            process_id = digest;
        }
        ops.push(KernelOp::Commit {
            commitment: order.clone(),
            buyer_sig: sign_digest(buyer_key, &digest),
            seller_sig: sign_digest(seller_key, &digest),
        });
        orders.push(order);
    }
    let total = orders.last().expect("at least one seller").running_total;
    ops.push(KernelOp::Resolve {
        process_id,
        running_total: total,
        commitments: orders.clone(),
        buyer_sig: sign_digest(
            buyer_key,
            &typed_data_hash(&domain, &resolve_struct_hash(&process_id, &total)),
        ),
    });
    (orders, ops)
}

/// One first order of `(buyer, seller)` under the provenance checkout,
/// committed and resolved.
fn settled_first_order(
    buyer_key: &SigningKey,
    seller_key: &SigningKey,
    salt: u64,
) -> (Commitment, Vec<KernelOp>) {
    let (root, _) = checkout_with_provenance();
    let (mut orders, ops) = settled_process_under(buyer_key, &[seller_key], root, salt);
    (orders.remove(0), ops)
}

fn batch(
    ops: Vec<KernelOp>,
    claims: Vec<UsageClaim>,
    prev_state: KernelStateSnapshot,
) -> BatchInput {
    BatchInput {
        chain_id: CHAIN_ID,
        verifying_contract: CORE,
        block_timestamp: 1000,
        operations: ops,
        prev_state,
        usage_claims: claims,
        usage_period: PERIOD,
    }
}

/// A first order's claim: the provenance naming `agreement()` and
/// `process_design()`, proved under the provenance checkout.
fn first_order_claim(order: &Commitment) -> UsageClaim {
    let (_, proof) = checkout_with_provenance();
    UsageClaim {
        order: order.clone(),
        provenance: Some(UsageProvenance {
            agreement_hash: agreement(),
            process_design_hash: process_design(),
            inclusion_proof: proof,
        }),
    }
}

/// A claim that names no process design: the counter counts it under the
/// attribution it stored.
fn seller_claim(order: &Commitment) -> UsageClaim {
    UsageClaim {
        order: order.clone(),
        provenance: None,
    }
}

fn use_of(process_design_hash: B256, process_id: B256, seller: Address) -> BatchUse {
    BatchUse {
        process_design_hash,
        process_id,
        seller,
    }
}

// ── Attribution: the first order names the process design ─────────

/// A process's first order, its provenance leaf proved under its signed
/// fingerprint, gives one use naming the process design. A process committed
/// and resolved by the same batch is claimable by that batch: claims are
/// applied against the post-state.
#[test]
fn a_first_order_s_claim_with_its_provenance_names_the_process_design() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, ops) = settled_first_order(&buyer, &seller, 1);
    let input = batch(ops, vec![first_order_claim(&order)], empty_snapshot());

    let (_, _, events, _) = run_both_with_state(&input).expect("batch applies");

    assert_eq!(
        events.uses,
        vec![use_of(process_design(), pid(&order), SELLER1)],
        "one use: the process design, the process and the seller"
    );
    assert_eq!(events.usage_period, PERIOD);
    // The committed hash is held to its preimage, written out by hand, in
    // `the_usage_hash_commits_the_guest_s_provenance_key`, never to the
    // guest's own hash function.
}

/// Only the first order names the process design. An order of the same
/// process whose signed `processId` is not zero is refused when its claim
/// carries a provenance, even though its signed fingerprint holds the leaf:
/// the counter's `NotRootOrder`.
#[test]
fn a_provenance_on_an_order_that_is_not_the_first_is_refused() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller1 = make_signing_key(SELLER1_KEY);
    let seller2 = make_signing_key(SELLER2_KEY);
    let (root, proof) = checkout_with_provenance();
    let (orders, ops) = settled_process_under(&buyer, &[&seller1, &seller2], root, 1);
    assert_ne!(
        orders[1].process_id,
        B256::ZERO,
        "the second order names its process"
    );

    let claim = UsageClaim {
        order: orders[1].clone(),
        provenance: Some(UsageProvenance {
            agreement_hash: agreement(),
            process_design_hash: process_design(),
            inclusion_proof: proof,
        }),
    };
    match run_both_with_state(&batch(ops, vec![claim], empty_snapshot())).map(|_| ()) {
        Err(KernelError::UsageNotRootOrder(_)) => {}
        other => panic!("expected UsageNotRootOrder, got {other:?}"),
    }
}

/// A claim without a provenance names no process design: its use carries a
/// zero process design hash, and the counter counts it under the stored
/// attribution, or skips it when there is none.
#[test]
fn a_claim_without_a_provenance_names_no_process_design() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller1 = make_signing_key(SELLER1_KEY);
    let seller2 = make_signing_key(SELLER2_KEY);
    let (root, _) = checkout_with_provenance();
    let (orders, ops) = settled_process_under(&buyer, &[&seller1, &seller2], root, 1);

    let (_, _, events, _) = run_both_with_state(&batch(
        ops,
        vec![seller_claim(&orders[1])],
        empty_snapshot(),
    ))
    .expect("batch applies");
    assert_eq!(
        events.uses,
        vec![use_of(B256::ZERO, pid(&orders[0]), address_of(&seller2))]
    );
}

/// The first order may be claimed without its provenance too, once its
/// process is attributed: its use names no process design.
#[test]
fn a_first_order_s_claim_without_a_provenance_names_no_process_design() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, ops) = settled_first_order(&buyer, &seller, 1);
    let (_, _, events, _) =
        run_both_with_state(&batch(ops, vec![seller_claim(&order)], empty_snapshot()))
            .expect("batch applies");
    assert_eq!(events.uses, vec![use_of(B256::ZERO, pid(&order), SELLER1)]);
}

/// Usage is what a FINISHED process leaves behind. A claim against an order
/// that is merely committed is refused, with or without a provenance — the
/// inverse of the attestation gate, which wants the process still open.
#[test]
fn rejects_a_claim_against_an_unresolved_order() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, mut ops) = settled_first_order(&buyer, &seller, 1);
    ops.truncate(1); // commit only — no resolve

    for claim in [first_order_claim(&order), seller_claim(&order)] {
        match run_both_with_state(&batch(ops.clone(), vec![claim], empty_snapshot())).map(|_| ()) {
            Err(KernelError::UsageOrderNotResolved(_)) => {}
            other => panic!("expected UsageOrderNotResolved, got {other:?}"),
        }
    }
}

/// An order the batch path never committed is no use.
#[test]
fn rejects_a_claim_against_an_unknown_order() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, _) = settled_first_order(&buyer, &seller, 1);
    match run_both_with_state(&batch(vec![], vec![seller_claim(&order)], empty_snapshot()))
        .map(|_| ())
    {
        Err(KernelError::UsageOrderNotResolved(_)) => {}
        other => panic!("expected UsageOrderNotResolved, got {other:?}"),
    }
}

// ── The provenance leaf binds both keys ───────────────────────────

/// The provenance bytes are reproduced from BOTH keys, so a claim naming an
/// agreementHash or a process design the order never committed derives a
/// leaf not in the tree.
#[test]
fn a_provenance_naming_another_agreement_or_process_design_is_refused() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, ops) = settled_first_order(&buyer, &seller, 1);
    let (_, proof) = checkout_with_provenance();

    for (agreement_hash, process_design_hash) in [
        (keccak256(b"another-agreement"), process_design()),
        (agreement(), keccak256(b"another-process-design")),
    ] {
        let claim = UsageClaim {
            order: order.clone(),
            provenance: Some(UsageProvenance {
                agreement_hash,
                process_design_hash,
                inclusion_proof: proof.clone(),
            }),
        };
        match run_both_with_state(&batch(ops.clone(), vec![claim], empty_snapshot())).map(|_| ()) {
            Err(KernelError::UsageInvalidInclusionProof) => {}
            other => panic!("expected UsageInvalidInclusionProof, got {other:?}"),
        }
    }
}

/// A key other than the format's provenance leaf: the one a prover could
/// name when the guest took the provenance leaf's key as a batch input
/// (blind audit F-7). No batch input carries it now.
fn forged_provenance_key() -> B256 {
    keccak256(b"figaro-modalities")
}

/// The provenance proves against the guest's own constant: an order whose
/// agreement carries the provenance bytes under any other key attributes
/// nothing, on the relay's run and on the guest's.
#[test]
fn a_provenance_opens_only_under_the_guest_s_provenance_key() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let leaf = format_leaf(
        &forged_provenance_key(),
        &provenance_leaf_data_hash(&agreement(), &process_design()),
    );
    let (mut orders, ops) = settled_process_under(&buyer, &[&seller], leaf, 1);
    let claim = UsageClaim {
        order: orders.remove(0),
        provenance: Some(UsageProvenance {
            agreement_hash: agreement(),
            process_design_hash: process_design(),
            inclusion_proof: vec![],
        }),
    };
    let input = batch(ops, vec![claim], empty_snapshot());

    match run_both_with_state(&input).map(|_| ()) {
        Err(KernelError::UsageInvalidInclusionProof) => {}
        other => panic!("the relay's run: expected UsageInvalidInclusionProof, got {other:?}"),
    }
    match guest_input(&input).map(|_| ()) {
        Err(KernelError::UsageInvalidInclusionProof) => {}
        other => panic!("the guest's input: expected UsageInvalidInclusionProof, got {other:?}"),
    }
}

// ── Once per (process, seller) in a batch; once ever is the counter's ──

/// A claim presented again in a later batch proves again: the order stays
/// RESOLVED, and the guest keeps no counted set. The use it yields is the
/// same one, and the counter, whose `sellerCounted` holds for both routes,
/// skips it.
#[test]
fn a_claim_presented_in_a_later_batch_yields_the_same_use() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, ops) = settled_first_order(&buyer, &seller, 1);
    let first = batch(ops, vec![first_order_claim(&order)], empty_snapshot());
    let (_, _, first_events, post) = run_both_with_state(&first).expect("first batch applies");

    let again = batch(vec![], vec![first_order_claim(&order)], post.to_snapshot());
    let (_, _, again_events, _) = run_both_with_state(&again).expect("the claim proves again");
    assert_eq!(again_events.uses, first_events.uses);
}

/// The guest proves a claim against the post-state it reads from its witness:
/// a claim batch whose witness leaves out the claimed order is refused, never
/// read as an order that did not resolve.
#[test]
fn the_guest_refuses_a_claim_whose_order_the_witness_leaves_out() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, ops) = settled_first_order(&buyer, &seller, 1);
    let (_, _, _, post) =
        run_both_with_state(&batch(ops, vec![], empty_snapshot())).expect("the order settles");
    let claim_batch = batch(vec![], vec![first_order_claim(&order)], post.to_snapshot());

    let honest = guest_input(&claim_batch).expect("the claim batch's witness");
    assert_eq!(
        honest.prev_witness.orders.len(),
        1,
        "the witness carries the claimed order"
    );
    assert!(apply_guest(&honest).is_ok());

    let mut missing = honest.clone();
    missing.prev_witness.orders.clear();
    assert!(matches!(
        apply_guest(&missing).unwrap_err(),
        KernelError::UnwitnessedKey
    ));
}

/// The same claim twice in one batch is one use.
#[test]
fn a_claim_given_twice_in_one_batch_is_one_use() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, ops) = settled_first_order(&buyer, &seller, 1);
    for claims in [
        vec![first_order_claim(&order), first_order_claim(&order)],
        vec![seller_claim(&order), seller_claim(&order)],
    ] {
        let (_, _, events, _) = run_both_with_state(&batch(ops.clone(), claims, empty_snapshot()))
            .expect("batch applies");
        assert_eq!(
            events.uses.len(),
            1,
            "one use for the one (process, seller)"
        );
    }
}

/// The first order's seller claimed both without and with the provenance is
/// one use, and it names the process design whatever the claims' order: a
/// repeat of the (process, seller) adds nothing, and never takes the
/// attribution away.
#[test]
fn a_repeat_of_the_first_order_s_seller_keeps_the_attribution() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, ops) = settled_first_order(&buyer, &seller, 1);
    for claims in [
        vec![seller_claim(&order), first_order_claim(&order)],
        vec![first_order_claim(&order), seller_claim(&order)],
    ] {
        let (_, _, events, _) = run_both_with_state(&batch(ops.clone(), claims, empty_snapshot()))
            .expect("batch applies");
        assert_eq!(
            events.uses,
            vec![use_of(process_design(), pid(&order), SELLER1)]
        );
    }
}

/// A second order of the same seller in the same process adds nothing.
#[test]
fn two_orders_of_one_seller_in_one_process_are_one_use() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (root, _) = checkout_with_provenance();
    let (orders, ops) = settled_process_under(&buyer, &[&seller, &seller], root, 1);
    let claims = vec![first_order_claim(&orders[0]), seller_claim(&orders[1])];
    let (_, _, events, _) =
        run_both_with_state(&batch(ops, claims, empty_snapshot())).expect("batch applies");
    assert_eq!(
        events.uses,
        vec![use_of(process_design(), pid(&orders[0]), SELLER1)],
        "one use for the one seller of the process"
    );
}

/// Each seller of a process is one use, and the use that attributes the
/// process comes first in the batch, whatever the claims' order: the counter
/// reads the uses in order, and a use naming no process design before its
/// process is attributed would be skipped.
#[test]
fn the_attributing_use_comes_before_the_seller_uses() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller1 = make_signing_key(SELLER1_KEY);
    let seller2 = make_signing_key(SELLER2_KEY);
    let (root, _) = checkout_with_provenance();
    let (orders, ops) = settled_process_under(&buyer, &[&seller1, &seller2], root, 1);
    let process_id = pid(&orders[0]);
    assert_eq!(
        pid(&orders[1]),
        process_id,
        "both orders are of one process"
    );

    let claims = vec![seller_claim(&orders[1]), first_order_claim(&orders[0])];
    let (_, _, events, _) =
        run_both_with_state(&batch(ops, claims, empty_snapshot())).expect("batch applies");
    assert_eq!(
        events.uses,
        vec![
            use_of(process_design(), process_id, address_of(&seller1)),
            use_of(B256::ZERO, process_id, address_of(&seller2)),
        ],
        "one use per seller of the process, the attributing one first"
    );
}

/// A claim naming no process design, repeated, adds nothing and moves
/// nothing: the uses stay in the order of their first claims. Only a repeat
/// that names a process design moves its use ahead of the others.
#[test]
fn a_repeated_claim_naming_no_process_design_keeps_its_place() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller1 = make_signing_key(SELLER1_KEY);
    let seller2 = make_signing_key(SELLER2_KEY);
    let (root, _) = checkout_with_provenance();
    let (orders, ops) = settled_process_under(&buyer, &[&seller1, &seller2], root, 1);
    let process_id = pid(&orders[0]);

    let claims = vec![
        seller_claim(&orders[0]),
        seller_claim(&orders[1]),
        seller_claim(&orders[1]),
    ];
    let (_, _, events, _) =
        run_both_with_state(&batch(ops, claims, empty_snapshot())).expect("batch applies");
    assert_eq!(
        events.uses,
        vec![
            use_of(B256::ZERO, process_id, address_of(&seller1)),
            use_of(B256::ZERO, process_id, address_of(&seller2)),
        ],
        "two uses, in the order of their first claims"
    );
}

/// The attributing claim of a (process, seller) already claimed without a
/// provenance replaces that seller's use and no other. Another seller's use
/// claimed before it stays, whether that seller's wallet sorts below the
/// first order's seller or above it.
#[test]
fn an_attributing_claim_replaces_its_own_seller_s_use_and_no_other() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller1 = make_signing_key(SELLER1_KEY);
    let seller2 = make_signing_key(SELLER2_KEY);
    assert_ne!(address_of(&seller1), address_of(&seller2));
    let (root, _) = checkout_with_provenance();
    // Each arrangement puts the other seller on one side of the first
    // order's seller: below it in one, above it in the other.
    for (first, other) in [(&seller1, &seller2), (&seller2, &seller1)] {
        let (orders, ops) = settled_process_under(&buyer, &[first, other], root, 1);
        let process_id = pid(&orders[0]);
        let claims = vec![
            seller_claim(&orders[1]),
            seller_claim(&orders[0]),
            first_order_claim(&orders[0]),
        ];
        let (_, _, events, _) =
            run_both_with_state(&batch(ops, claims, empty_snapshot())).expect("batch applies");
        assert_eq!(
            events.uses,
            vec![
                use_of(process_design(), process_id, address_of(first)),
                use_of(B256::ZERO, process_id, address_of(other)),
            ],
            "the first order's seller attributed, the other seller's use kept"
        );
    }
}

/// Only an order at status 2, resolved, is a use. A previous state that holds
/// an order at any other status is refused like a committed one, so no
/// status above resolved counts.
#[test]
fn a_claim_against_an_order_at_a_status_other_than_resolved_is_refused() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, _) = settled_first_order(&buyer, &seller, 1);
    let (order_hash, _) = derive_commitment_ids(&domain_separator(CHAIN_ID, CORE), &order);
    let at = |status: u8| KernelStateSnapshot {
        processes: vec![],
        order_status: vec![(order_hash, status)],
    };
    run_both_with_state(&batch(vec![], vec![seller_claim(&order)], at(2)))
        .expect("an order at status 2 is a use");
    for status in [1u8, 3, 255] {
        match run_both_with_state(&batch(vec![], vec![seller_claim(&order)], at(status)))
            .map(|_| ())
        {
            Err(KernelError::UsageOrderNotResolved(h)) => assert_eq!(h, order_hash),
            other => panic!("status {status}: expected UsageOrderNotResolved, got {other:?}"),
        }
    }
}

/// Many buyers through ONE seller are many processes, each its own use; the
/// counter's breadth counts the one seller once.
#[test]
fn many_buyers_through_one_seller_are_many_processes() {
    let buyer = make_signing_key(BUYER_KEY);
    let buyer2 = make_signing_key(BUYER2_KEY);
    let seller = make_signing_key(SELLER1_KEY);

    let (order_a, ops_a) = settled_first_order(&buyer, &seller, 1);
    let (order_b, ops_b) = settled_first_order(&buyer, &seller, 2);
    let (order_c, ops_c) = settled_first_order(&buyer2, &seller, 3);

    let ops: Vec<KernelOp> = ops_a.into_iter().chain(ops_b).chain(ops_c).collect();
    let claims = vec![
        first_order_claim(&order_a),
        first_order_claim(&order_b),
        first_order_claim(&order_c),
    ];
    let (_, _, events, _) =
        run_both_with_state(&batch(ops, claims, empty_snapshot())).expect("batch applies");
    assert_eq!(
        events.uses,
        vec![
            use_of(process_design(), pid(&order_a), SELLER1),
            use_of(process_design(), pid(&order_b), SELLER1),
            use_of(process_design(), pid(&order_c), SELLER1),
        ]
    );
}

// ── The hash the verifier re-derives ──────────────────────────────

/// The period and the provenance key are COMMITTED, not incidental: the
/// counter re-checks both, and a batch proven for one period must not resolve
/// into another. Every field of a use is covered too.
#[test]
fn the_usage_hash_covers_the_period_the_provenance_key_and_every_field() {
    let uses = vec![use_of(
        keccak256(b"a-process-design"),
        keccak256(b"a-process"),
        SELLER1,
    )];
    let base = compute_usage_accrual_hash(0, &provenance_key(), &uses);

    let mut other_design = uses.clone();
    other_design[0].process_design_hash = B256::ZERO;
    assert_ne!(
        base,
        compute_usage_accrual_hash(0, &provenance_key(), &other_design),
        "the process design is covered"
    );
    let mut other_process = uses.clone();
    other_process[0].process_id = keccak256(b"another-process");
    assert_ne!(
        base,
        compute_usage_accrual_hash(0, &provenance_key(), &other_process),
        "the process is covered"
    );
    let mut other_seller = uses.clone();
    other_seller[0].seller = Address::ZERO;
    assert_ne!(
        base,
        compute_usage_accrual_hash(0, &provenance_key(), &other_seller),
        "the seller is covered"
    );
    assert_ne!(
        base,
        compute_usage_accrual_hash(1, &provenance_key(), &uses),
        "period is covered"
    );
    assert_ne!(
        base,
        compute_usage_accrual_hash(0, &keccak256(b"other-clause"), &uses),
        "provenance key is covered"
    );
    assert_ne!(
        base,
        compute_usage_accrual_hash(0, &provenance_key(), &[]),
        "the uses are covered"
    );
}

/// THE CROSS-LANGUAGE LOCK. Both sides pack this hash by hand — Rust here,
/// hand-rolled assembly in `FigaroBatchVerifier._hashUsage` — and each has an
/// independent mirror in its own test suite. That proves each side is
/// self-consistent, which is not the same as proving they AGREE. This vector
/// is asserted verbatim in
/// `FigaroBatchVerifierTest.test_usageHash_matchesTheRustVector`; if either
/// layout drifts by a byte, exactly one of the two tests fails and says so.
///
/// The `b"artifact-a"` / `b"process-a"` / `b"process-b"` literals below are
/// OPAQUE PREIMAGE BYTES, not a name for anything — they are pinned
/// byte-for-byte to the Solidity side of the vector. Renaming them here
/// without renaming them there (and re-deriving the expected hash) breaks the
/// lock. A first order's use naming a process design, then a seller's use
/// naming none.
#[test]
fn the_usage_hash_matches_the_solidity_vector() {
    let uses = vec![
        use_of(
            keccak256(b"artifact-a"),
            keccak256(b"process-a"),
            address!("0000000000000000000000000000000000000001"),
        ),
        use_of(
            B256::ZERO,
            keccak256(b"process-b"),
            address!("0000000000000000000000000000000000000002"),
        ),
    ];

    assert_eq!(
        compute_usage_accrual_hash(3, &keccak256(b"prov"), &uses),
        b256!("87b4703cc26e95b8a72b5d264756838b8305b7087184deb94f0856f8e7c1fc96")
    );
}

/// One use, its preimage written out byte by byte: the layout
/// `period(1) ‖ provenanceLeaf(32) ‖ n(8) ‖ [processDesignHash(32) ‖
/// processId(32) ‖ seller(20)]`, span `41 + 84n` — here 125 bytes.
/// `FigaroBatchVerifierTest.test_usageHash_matchesTheOneUseRustVector` pins
/// the same preimage and hash.
#[test]
fn the_one_use_usage_hash_is_its_written_preimage() {
    let design = keccak256(b"artifact-a");
    let prov = keccak256(b"prov");
    let process = keccak256(b"process-a");
    let seller = address!("0000000000000000000000000000000000000001");
    let uses = vec![use_of(design, process, seller)];

    let mut preimage = Vec::new();
    preimage.push(3u8);
    preimage.extend_from_slice(prov.as_slice());
    preimage.extend_from_slice(&1u64.to_be_bytes());
    preimage.extend_from_slice(design.as_slice());
    preimage.extend_from_slice(process.as_slice());
    preimage.extend_from_slice(seller.as_slice());
    assert_eq!(preimage.len(), 41 + 84);

    let hash = compute_usage_accrual_hash(3, &prov, &uses);
    assert_eq!(hash, keccak256(&preimage));
    assert_eq!(
        hash,
        b256!("870a33d0096a615058d94c1315ebce3e38f3cbe3121c5c29c4cf31d4b35648f5")
    );
}

/// The usage hash the chain checks commits the guest's own provenance key,
/// so a batch the guest proved carries no other key to the counter's
/// `ProvenanceLeafMismatch`: no batch input names one.
#[test]
fn the_usage_hash_commits_the_guest_s_provenance_key() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, ops) = settled_first_order(&buyer, &seller, 1);
    let input = batch(ops, vec![first_order_claim(&order)], empty_snapshot());

    // Both entries; `run_both` holds the guest's public values to the relay's.
    let (pv, _, _) = run_both(&input).expect("batch applies");
    // The hash `FigaroBatchVerifier._hashUsage` derives for this batch, its
    // preimage written out, with the provenance key as `UsageCounter`
    // declares it (`keccak256("figaro-agreement-provenance")`, written here
    // as its literal word).
    let mut preimage = Vec::new();
    preimage.push(PERIOD);
    preimage.extend_from_slice(
        b256!("26dc18a2251a8f4629ada6df88b7c98553e011c08682d28ce5bb51a441227dc6").as_slice(),
    );
    preimage.extend_from_slice(&1u64.to_be_bytes());
    preimage.extend_from_slice(process_design().as_slice());
    preimage.extend_from_slice(pid(&order).as_slice());
    preimage.extend_from_slice(SELLER1.as_slice());
    assert_eq!(
        pv.usage_accrual_hash,
        keccak256(&preimage),
        "the guest commits the format's provenance key"
    );
}

/// A batch that credits nothing still commits a usage hash: the empty case
/// is the normal one for trade after the reward closes. Every producer puts
/// the fixed provenance key in it (the guest commits `PROVENANCE_LEAF_KEY`,
/// the relay sends it, and `UsageCounter` refuses any other key), so the
/// empty batch the verifier derives is `period ‖ key ‖ 0`.
///
/// Worked by hand for period 0, independently of the guest: the 41-byte
/// preimage is `0x00`, then the key
/// `0x26dc18a2…227dc6` (`cast keccak "figaro-agreement-provenance"`), then
/// eight zero bytes. `cast keccak 0x0026dc18…227dc60000000000000000` gives
/// `0xebf298b9…75436d`. The Solidity side holds the same word: it is the
/// `usageAccrualHash` of the "lands" vector in
/// `test/fixtures/public-values-vectors.json`, which
/// `PublicValuesVectorsTest.test_aBatchOnTheStoredRootLandsOnItsNewRoot`
/// lands through `FigaroBatchVerifier._hashUsage` under period 0, this key
/// and no use: the batch lands only if the contract derives this word.
#[test]
fn the_empty_usage_hash_is_the_one_the_verifier_derives() {
    let expected = b256!("ebf298b9879a3b56eec90e41599e43791a44937d92eca2a651b7d5f06275436d");
    assert_eq!(
        compute_usage_accrual_hash(0, &PROVENANCE_LEAF_KEY, &[]),
        expected,
        "the empty batch's usage hash under the fixed provenance key"
    );
    let lands = common::fixture("public-values-vectors.json")["vectors"]
        .as_array()
        .expect("vectors")
        .iter()
        .find(|v| v["name"] == "lands")
        .expect("the fixture's landing vector")
        .clone();
    assert_eq!(
        common::b256(&lands["usageAccrualHash"]),
        expected,
        "the word the verifier's own hash accepts in the landing vector"
    );
}

// ── Claims move no state ──────────────────────────────────────────

/// A claim moves no state: the root a batch reaches is the one its
/// operations reach, with or without claims. Counting is the counter's.
#[test]
fn crediting_usage_leaves_the_state_root_where_the_operations_left_it() {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (order, ops) = settled_first_order(&buyer, &seller, 1);

    let without = batch(ops.clone(), vec![], empty_snapshot());
    let with = batch(ops, vec![first_order_claim(&order)], empty_snapshot());

    let (pv_without, _, _, _) = run_both_with_state(&without).expect("applies");
    let (pv_with, _, _, _) = run_both_with_state(&with).expect("applies");

    assert_eq!(pv_without.prev_state_root, pv_with.prev_state_root);
    assert_eq!(
        pv_without.new_state_root, pv_with.new_state_root,
        "claims move no state"
    );
    assert_ne!(
        pv_without.usage_accrual_hash, pv_with.usage_accrual_hash,
        "they move the usage hash"
    );
}

// ── The provenance leaf on the attestation path ───────────────────

/// A buyer attestation of the reserved provenance leaf on an OPEN process:
/// the order is committed (not resolved) under an agreement whose lone
/// leaf is the provenance leaf over the bytes hashing to `committed`, and
/// the attestation carries `witness`.
fn provenance_attestation(
    committed: B256,
    witness: AttestationWitness,
    content_ref: B256,
) -> (BatchInput, B256) {
    let buyer = make_signing_key(BUYER_KEY);
    let seller = make_signing_key(SELLER1_KEY);
    let (mut orders, mut ops) = settled_process_under(
        &buyer,
        &[&seller],
        format_leaf(&provenance_key(), &committed),
        7,
    );
    let order = orders.remove(0);
    ops.truncate(1); // commit only: attestation is evidence within an open process

    let domain = domain_separator(CHAIN_ID, CORE);
    let (order_hash, process_id) = derive_commitment_ids(&domain, &order);
    let digest = typed_data_hash(
        &domain,
        &attest_buyer_struct_hash(&process_id, &order_hash, &provenance_key(), 0, &content_ref),
    );
    ops.push(KernelOp::AttestAsBuyer {
        target: order,
        clause_id: provenance_key(),
        stage: 0,
        content_ref,
        buyer_sig: sign_digest(&buyer, &digest),
        proof: witness,
    });
    (batch(ops, vec![], empty_snapshot()), process_id)
}

/// The provenance leaf is attested like any leaf, on inclusion alone: the
/// guest binds the leaf's hash and cannot read its bytes, exactly as the
/// coordinator cannot, and the contentRef is re-emitted as signed. The
/// check that the bytes name the registered agreement and process design
/// stays at the usage claim, so a signed agreement whose provenance leaf
/// carries bytes that are not the format's reproduction is attested too.
#[test]
fn a_provenance_attestation_is_accepted_on_inclusion_alone() {
    let upper = |w: &B256| -> String { w.iter().map(|b| format!("{b:02X}")).collect() };
    let not_the_reproduction = format!(
        "{{\"agreementHash\":\"0x{}\",\"processDesignHash\":\"0x{}\"}}",
        upper(&agreement()),
        upper(&process_design())
    );
    for committed in [
        provenance_leaf_data_hash(&agreement(), &process_design()),
        keccak256(not_the_reproduction.as_bytes()),
    ] {
        let content_ref = keccak256(b"the buyer's evidence");
        let witness = AttestationWitness {
            clause_data_hash: committed,
            inclusion_proof: vec![],
        };
        let (input, process_id) = provenance_attestation(committed, witness, content_ref);

        let (_, _, events, _) =
            run_both_with_state(&input).expect("the provenance attestation applies");
        assert_eq!(events.attestations.len(), 1);
        assert_eq!(events.attestations[0].clause_id, provenance_key());
        assert_eq!(events.attestations[0].process_id, process_id);
        assert_eq!(events.attestations[0].content_ref, content_ref);
    }
}

/// A provenance fingerprint the order never committed, one naming another
/// agreement or another process design, opens no leaf of the signed
/// agreement.
#[test]
fn a_provenance_attestation_of_an_uncommitted_leaf_is_refused() {
    let committed = provenance_leaf_data_hash(&agreement(), &process_design());
    for other in [
        provenance_leaf_data_hash(&agreement(), &keccak256(b"a-different-process-design")),
        provenance_leaf_data_hash(&keccak256(b"another-agreement"), &process_design()),
    ] {
        let witness = AttestationWitness {
            clause_data_hash: other,
            inclusion_proof: vec![],
        };
        let (input, _) = provenance_attestation(committed, witness, keccak256(b"evidence"));
        match run_both_with_state(&input).map(|_| ()) {
            Err(KernelError::InvalidInclusionProof) => {}
            other => panic!("expected InvalidInclusionProof, got {other:?}"),
        }
    }
}
