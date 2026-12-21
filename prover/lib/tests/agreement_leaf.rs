/// The agreement format's leaf, and the reserved provenance leaf on the
/// attestation path: attested on inclusion alone, as the coordinator does.
///
/// Every batch runs through both entries of the rules (`common::run_both_with_state`:
/// the relay's native run and the guest's `apply_guest`).
use alloy_primitives::{b256, keccak256, B256, U256};

use figaro_kernel::eip712::*;
use figaro_kernel::kernel::{derive_commitment_ids, format_leaf};
use figaro_kernel::types::*;

mod common;
use common::run_both_with_state;
use figaro_test_support::{
    domain, empty_snapshot, make_signing_key, sign_commitment, sign_digest, BUYER, BUYER_KEY,
    CHAIN_ID, CORE, SELLER1, SELLER1_KEY, TOKEN,
};

/// The reserved provenance leaf's key — a constant of the agreement
/// format, never a clause key.
fn provenance_key() -> B256 {
    keccak256(b"figaro-agreement-provenance")
}

/// The guest's leaf of the agreement format, held to a vector computed outside
/// Rust with Foundry's `cast`: `cast keccak $(cast keccak $(cast concat-hex
/// $(cast keccak a-clause-key) $(cast keccak clause-bytes)))`. The tests here
/// build their agreements with the guest's own `format_leaf`, so this vector
/// is what keeps them from agreeing with a wrong leaf.
#[test]
fn the_agreement_leaf_is_the_double_hash_of_key_and_content() {
    assert_eq!(
        format_leaf(&keccak256(b"a-clause-key"), &keccak256(b"clause-bytes")),
        b256!("b81bcbd61adcc146d367ccb7d88fde0edfb77db927c663b6540908d2ac28fa8a"),
    );
}

/// The provenance leaf's canonical JSON, over both keys.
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

fn agreement() -> B256 {
    keccak256(b"an-agreement")
}

fn process_design() -> B256 {
    keccak256(b"a-process-design")
}

/// A buyer attestation of the reserved provenance leaf on an open process:
/// the order is committed under an agreement whose lone leaf is the
/// provenance leaf over the bytes hashing to `committed`, and the attestation
/// carries `witness`.
fn provenance_attestation(
    committed: B256,
    witness: AttestationWitness,
    content_ref: B256,
) -> (BatchInput, B256) {
    let buyer = make_signing_key(BUYER_KEY);
    let domain = domain();
    let order = Commitment {
        process_id: B256::ZERO,
        buyer: BUYER,
        seller: SELLER1,
        token: TOKEN,
        payment: U256::from(100u64),
        running_total: U256::from(100u64),
        checkout_hash: format_leaf(&provenance_key(), &committed),
        salt: U256::from(7u64),
        commit_deadline: U256::from(2000u64),
    };
    let (order_hash, process_id) = derive_commitment_ids(&domain, &order);
    let digest = typed_data_hash(
        &domain,
        &attest_buyer_struct_hash(&process_id, &order_hash, &provenance_key(), 0, &content_ref),
    );
    let operations = vec![
        KernelOp::Commit {
            commitment: order.clone(),
            buyer_sig: sign_commitment(&order, &domain, &buyer),
            seller_sig: sign_commitment(&order, &domain, &make_signing_key(SELLER1_KEY)),
        },
        KernelOp::AttestAsBuyer {
            target: order,
            clause_id: provenance_key(),
            stage: 0,
            content_ref,
            buyer_sig: sign_digest(&buyer, &digest),
            proof: witness,
        },
    ];
    (
        BatchInput {
            chain_id: CHAIN_ID,
            verifying_contract: CORE,
            block_timestamp: 1000,
            operations,
            prev_state: empty_snapshot(),
        },
        process_id,
    )
}

/// The provenance leaf is attested like any leaf, on inclusion alone: the
/// guest binds the leaf's hash and cannot read its bytes, exactly as the
/// coordinator cannot, and the contentRef is re-emitted as signed. So a signed
/// agreement whose provenance leaf carries bytes other than the format's is
/// attested too.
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
