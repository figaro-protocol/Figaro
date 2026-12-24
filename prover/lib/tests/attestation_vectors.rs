//! The attestation lock: a batched attestation re-emits the
//! coordinator's event, byte for byte.
//!
//! `test/core/attestation/AttestationVectorsTest.t.sol` runs three direct
//! attestations on `AttestationCoordinator` over one order of a three-leaf
//! agreement (a seller's on a clause, the buyer's on another at stage 1, the
//! buyer's on the reserved provenance leaf) and writes each call's arguments
//! and the log it emitted to `test/fixtures/attestation-vectors.json`. This
//! file commits the same order, submits the same arguments as batched
//! attestations — the `clauseDataHash`, the inclusion proof and the
//! `contentRef`, nothing else — through both entries of the rules (the
//! relay's native run and the guest's `apply_guest`, `common::run_both`,
//! which holds the two to the same events and the same public values), and
//! asserts that each event they produce encodes to the coordinator's topics
//! and data. The events hash into public value 5, which the guest commits.
use alloy_primitives::{Address, B256};
use k256::ecdsa::SigningKey;

use figaro_kernel::eip712::domain_separator;
use figaro_kernel::kernel::derive_commitment_ids;
use figaro_kernel::types::*;

mod common;
use common::{
    addr, attestation_witness, b256, encode_log, fixture, hex_bytes, run_both, run_both_with_state,
    s, u256, words,
};
use figaro_test_support::{
    empty_snapshot, make_signing_key, signed_attestation, signed_commit_under, signed_resolve,
    BUYER_KEY, SELLER1_KEY,
};

/// The fixture, its one order, and what the order's signatures and ids are
/// made from.
struct Vectors {
    fx: serde_json::Value,
    chain_id: u64,
    core: Address,
    domain: B256,
    buyer_key: SigningKey,
    seller_key: SigningKey,
    order: Commitment,
    process_id: B256,
}

fn vectors() -> Vectors {
    let fx = fixture("attestation-vectors.json");
    let chain_id: u64 = s(&fx["chainId"]).parse().unwrap();
    let core = addr(&fx["verifyingContract"]);
    let domain = domain_separator(chain_id, core);
    let buyer_key = make_signing_key(BUYER_KEY);
    let seller_key = make_signing_key(SELLER1_KEY);

    let order = Commitment {
        process_id: B256::ZERO,
        buyer: addr(&fx["buyer"]),
        seller: addr(&fx["seller"]),
        token: addr(&fx["token"]),
        payment: u256(&fx["payment"]),
        running_total: u256(&fx["payment"]),
        checkout_hash: b256(&fx["checkoutHash"]),
        salt: u256(&fx["salt"]),
        commit_deadline: u256(&fx["commitDeadline"]),
    };
    let (_, process_id) = derive_commitment_ids(&domain, &order);
    Vectors {
        fx,
        chain_id,
        core,
        domain,
        buyer_key,
        seller_key,
        order,
        process_id,
    }
}

#[test]
fn a_batched_attestation_emits_the_coordinator_s_event_bytes() {
    let Vectors {
        fx,
        chain_id,
        core,
        domain,
        buyer_key,
        seller_key,
        order,
        ..
    } = vectors();

    let count: usize = s(&fx["vectorCount"]).parse().unwrap();
    let mut operations = vec![signed_commit_under(
        &order,
        &domain,
        &buyer_key,
        &seller_key,
    )];
    for k in 0..count {
        let v = &fx[format!("v{k}")];
        let clause_id = b256(&v["clauseId"]);
        let stage: u8 = s(&v["stage"]).parse().unwrap();
        let content_ref = b256(&v["contentRef"]);
        let proof = attestation_witness(v);
        let (role, key) = match s(&v["role"]) {
            "seller" => (AttesterRole::Seller, &seller_key),
            "buyer" => (AttesterRole::Buyer, &buyer_key),
            other => panic!("unknown role {other}"),
        };
        operations.push(signed_attestation(
            role,
            &order,
            clause_id,
            stage,
            content_ref,
            proof,
            (&domain, key),
        ));
    }

    let input = BatchInput {
        chain_id,
        verifying_contract: core,
        block_timestamp: 1000,
        operations,
        prev_state: empty_snapshot(),
    };
    let (_pv, _positions, events) = run_both(&input).expect("the attestations apply");

    assert_eq!(events.attestations.len(), count);
    for (k, e) in events.attestations.iter().enumerate() {
        let v = &fx[format!("v{k}")];
        let (topics, data) = encode_log(e);
        assert_eq!(
            topics,
            words(&v["topics"]),
            "vector {k}: the topics are the coordinator's"
        );
        assert_eq!(
            data,
            hex_bytes(&v["data"]),
            "vector {k}: the data is the coordinator's"
        );
    }
}

/// A signed attestation carries no nonce, so the same signed bytes are
/// accepted again in a later batch while the order is open, and the later
/// batch emits the same event again. A reader that keys evidence by the
/// event's fields reads nothing new (`docs/DESIGN_DECISIONS.md` § 27). Once
/// the order is resolved the same bytes are refused.
#[test]
fn the_same_signed_attestation_lands_again_in_a_later_batch_while_its_order_is_open() {
    let Vectors {
        fx,
        chain_id,
        core,
        domain,
        buyer_key,
        seller_key,
        order,
        process_id,
    } = vectors();

    let v = &fx["v0"];
    assert_eq!(s(&v["role"]), "seller", "vector 0 is the seller's");
    let clause_id = b256(&v["clauseId"]);
    let stage: u8 = s(&v["stage"]).parse().unwrap();
    let content_ref = b256(&v["contentRef"]);
    let attest = signed_attestation(
        AttesterRole::Seller,
        &order,
        clause_id,
        stage,
        content_ref,
        attestation_witness(v),
        (&domain, &seller_key),
    );
    let batch = |operations: Vec<KernelOp>, prev_state: KernelStateSnapshot| BatchInput {
        chain_id,
        verifying_contract: core,
        block_timestamp: 1000,
        operations,
        prev_state,
    };

    let first = batch(
        vec![
            signed_commit_under(&order, &domain, &buyer_key, &seller_key),
            attest.clone(),
        ],
        empty_snapshot(),
    );
    let (_, _, first_events, open) = run_both_with_state(&first).expect("the first batch applies");
    assert_eq!(first_events.attestations.len(), 1);

    let again = batch(vec![attest.clone()], open.to_snapshot());
    let (pv, _, again_events, still_open) =
        run_both_with_state(&again).expect("the same signed attestation applies again");
    assert_eq!(
        format!("{:?}", again_events.attestations),
        format!("{:?}", first_events.attestations),
        "the later batch emits the same event"
    );
    assert_eq!(pv.prev_state_root, pv.new_state_root, "and moves no state");

    let close = batch(
        vec![signed_resolve(
            process_id,
            order.running_total,
            vec![order.clone()],
            &domain,
            &buyer_key,
        )],
        still_open.to_snapshot(),
    );
    let (_, _, _, closed) = run_both_with_state(&close).expect("the buyer closes");
    let after = batch(vec![attest], closed.to_snapshot());
    assert!(
        matches!(
            run_both_with_state(&after),
            Err(KernelError::OrderAlreadyResolved)
        ),
        "after the closing the same signed attestation is refused"
    );
}
