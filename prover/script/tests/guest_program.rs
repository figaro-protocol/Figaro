//! Host-side integration tests for the figaro-prover SP1 guest program.
//!
//! Runs the guest in SP1's mock executor against canonical fixtures from
//! `figaro_prove_test::build_canonical_batch_input` and asserts the
//! committed PublicValues. Catches guest-program drift (the mirror rejecting
//! a previously-valid batch, public-values layout changes, etc.) without
//! the cost of a real SP1 proof — Stage 2 of the manual exerciser is the
//! cryptographic check; this is the correctness check.
//!
//! Mock execution emulates the RISC-V ELF in software: fast enough for
//! the regular `cargo test` loop, no proving keys involved.

use alloy_primitives::{keccak256, B256, U256};
use figaro_kernel::eip712::{commitment_struct_hash, typed_data_hash};
use figaro_kernel::kernel::{apply_batch_with_state, format_leaf};
use figaro_kernel::state::KernelState;
use figaro_kernel::types::{BatchInput, Commitment, KernelError, KernelOp, PublicValues};
use figaro_prove_test::build_canonical_batch_input;
use figaro_test_support::{
    domain, empty_snapshot, make_signing_key, sign_commitment, sign_resolve, BUYER, BUYER_KEY,
    CHAIN_ID, CORE, SELLER1, SELLER1_KEY, TOKEN,
};
use sp1_sdk::{Prover, ProverClient, SP1Stdin};

async fn execute_guest(input: &figaro_kernel::types::BatchInput) -> sp1_sdk::SP1PublicValues {
    execute_guest_input(&figaro_kernel::kernel::guest_input(input).expect("the batch's witness"))
        .await
}

/// Run the guest on a given input — one a dishonest prover may have altered.
async fn execute_guest_input(guest: &figaro_kernel::types::GuestInput) -> sp1_sdk::SP1PublicValues {
    let elf = sp1_sdk::include_elf!("figaro-prover");
    let client = ProverClient::builder().mock().build().await;
    let mut stdin = SP1Stdin::new();
    stdin.write(guest);
    let (public_values, _report) = client
        .execute(elf, stdin)
        .await
        .expect("guest execution failed");
    public_values
}

/// The refusal the guest's own rules give `guest` on the host: the guest
/// runs `apply_guest(&input).expect(..)` (`prover/program/src/main.rs`), so an
/// input the host refuses with this kind is one the guest aborts on for this
/// reason. A rejection test asserts the kind here before it runs the ELF, so
/// "no public values" cannot stand for a panic of another cause.
fn host_refusal(guest: &figaro_kernel::types::GuestInput) -> KernelError {
    match figaro_kernel::kernel::apply_guest(guest) {
        Err(e) => e,
        Ok(_) => panic!("the host applied the input the guest must refuse"),
    }
}

#[tokio::test]
async fn guest_output_matches_host_apply_batch_exactly() {
    // The strongest drift gate: the guest's committed PublicValues must
    // equal the relay's native run (`apply_batch_with_state`) on the identical input, field for
    // field — one mirror, two execution environments.
    let input = build_canonical_batch_input();
    let (host_pv, _positions, host_events, _) =
        apply_batch_with_state(&input).expect("the relay's native run");

    let pv_bytes = execute_guest(&input).await;
    // Byte equality against the host encoding first — these are the exact
    // bytes the on-chain verifier hashes against the proof's digest.
    assert_eq!(pv_bytes.as_slice(), host_pv.abi_encode().as_slice());
    let guest_pv = PublicValues::abi_decode(pv_bytes.as_slice()).expect("decode public values");

    // The batch runs on the chain and verifier it was signed for, from the
    // genesis root: the empty state's, recomputed here and never stored. The
    // deploy wiring pins the same value when the verifier lands on-chain.
    assert_eq!(guest_pv.chain_id, CHAIN_ID);
    assert_eq!(guest_pv.verifying_contract, CORE);
    assert_eq!(
        guest_pv.prev_state_root,
        KernelState::new().compute_root(),
        "prev root must be the empty-state genesis root",
    );

    assert_eq!(guest_pv.prev_state_root, host_pv.prev_state_root);
    assert_eq!(guest_pv.new_state_root, host_pv.new_state_root);
    assert_eq!(guest_pv.token_ops_hash, host_pv.token_ops_hash);
    assert_eq!(
        guest_pv.attestation_events_hash,
        host_pv.attestation_events_hash
    );
    assert_eq!(guest_pv.operations_hash, host_pv.operations_hash);
}

#[tokio::test]
async fn guest_program_rejects_corrupt_buyer_signature_on_commit() {
    // The guest's `apply_guest(&input).expect("invalid batch")` panics
    // when the mirror rejects an op (here: ECDSA recovery on a zeroed
    // `r`). SP1's mock executor catches the guest panic — `execute()`
    // returns Ok with the report from before the panic, but
    // `public_values` contains nothing (the panic preceded the
    // `commit()` call). A corrupt batch therefore surfaces as empty
    // public-values bytes; this assertion is the host-side regression
    // gate at the guest layer.
    // The witness is built from the valid batch; the guest's input is then
    // corrupted, as a dishonest prover would hand it over.
    let mut input = figaro_kernel::kernel::guest_input(&build_canonical_batch_input())
        .expect("the canonical batch's witness");
    if let KernelOp::Commit { buyer_sig, .. } = &mut input.operations[0] {
        buyer_sig.r = B256::ZERO;
    } else {
        panic!("expected first op to be Commit");
    }
    // The cause: a zero `r` recovers no signer.
    let refusal = host_refusal(&input);
    assert!(
        matches!(refusal, KernelError::InvalidSignature),
        "expected InvalidSignature, got {refusal:?}"
    );

    let elf = sp1_sdk::include_elf!("figaro-prover");
    let client = ProverClient::builder().mock().build().await;
    let mut stdin = SP1Stdin::new();
    stdin.write(&input);
    let (public_values, _report) = client
        .execute(elf, stdin)
        .await
        .expect("mock executor must finish");

    assert!(
        public_values.as_slice().is_empty(),
        "panicked guest must commit no public values; got {} bytes",
        public_values.as_slice().len(),
    );
}

/// ECDSA public-key recovery written out, `Q = r⁻¹ · (s · R − z · G)`, with
/// `R` the curve point whose x is `r` and whose y parity is `v − 27`: no
/// library refusal of a high `s` stands in the path. Returns the address of `Q`.
fn recover_without_s_check(
    digest: &B256,
    sig: &figaro_kernel::types::Signature,
) -> alloy_primitives::Address {
    use k256::elliptic_curve::{
        ops::Reduce, point::DecompressPoint, sec1::ToEncodedPoint, subtle::Choice, PrimeField,
    };
    use k256::{AffinePoint, FieldBytes, ProjectivePoint, Scalar};
    let r = Scalar::from_repr(FieldBytes::clone_from_slice(sig.r.as_slice())).expect("r below n");
    let s = Scalar::from_repr(FieldBytes::clone_from_slice(sig.s.as_slice())).expect("s below n");
    let z = <Scalar as Reduce<k256::U256>>::reduce_bytes(&FieldBytes::clone_from_slice(
        digest.as_slice(),
    ));
    let big_r = AffinePoint::decompress(
        &FieldBytes::clone_from_slice(sig.r.as_slice()),
        Choice::from(sig.v - 27),
    )
    .expect("r is a point's x");
    let q = (ProjectivePoint::from(big_r) * s - ProjectivePoint::GENERATOR * z)
        * r.invert().expect("r is not zero");
    let encoded = q.to_affine().to_encoded_point(false);
    alloy_primitives::Address::from_slice(&keccak256(&encoded.as_bytes()[1..])[12..])
}

#[tokio::test]
async fn guest_program_rejects_the_high_s_twin_of_the_buyer_signature() {
    // `(r, n − s, v')`, with `v'` the other recovery id, recovers the same
    // buyer as the valid `(r, s, v)`. FigaroCore's `ECDSA.recover` refuses it
    // (`ECDSAInvalidSignatureS`), so the guest, running on SP1's patched
    // `ecdsa`/`k256`, must refuse it too: a guest that accepted it would
    // commit exactly the canonical batch's public values.
    use k256::elliptic_curve::scalar::IsHigh;
    let mut input = figaro_kernel::kernel::guest_input(&build_canonical_batch_input())
        .expect("the canonical batch's witness");
    if let KernelOp::Commit { buyer_sig, .. } = &mut input.operations[0] {
        let mut rs = [0u8; 64];
        rs[..32].copy_from_slice(buyer_sig.r.as_slice());
        rs[32..].copy_from_slice(buyer_sig.s.as_slice());
        let low = k256::ecdsa::Signature::from_slice(&rs).expect("the canonical signature parses");
        assert!(
            bool::from(!low.s().is_high()),
            "the canonical signature is low-s"
        );
        let high_s = -*low.s().as_ref();
        assert!(bool::from(high_s.is_high()), "its twin is high-s");
        buyer_sig.s = B256::from_slice(&high_s.to_bytes());
        buyer_sig.v = 55 - buyer_sig.v;
    } else {
        panic!("expected first op to be Commit");
    }
    // The positive control: recovered by hand, with no check on s, the twin
    // names the canonical buyer, so the guest's abort below is the s check's
    // and nothing else's.
    if let KernelOp::Commit {
        commitment,
        buyer_sig,
        ..
    } = &input.operations[0]
    {
        let digest = typed_data_hash(&domain(), &commitment_struct_hash(commitment));
        assert_eq!(
            recover_without_s_check(&digest, buyer_sig),
            BUYER,
            "the twin recovers the canonical buyer"
        );
    }

    let pv_bytes = execute_guest_input(&input).await;
    assert!(
        pv_bytes.as_slice().is_empty(),
        "the high-s twin must abort the guest before any commitment; got {} bytes",
        pv_bytes.as_slice().len(),
    );
}

#[tokio::test]
async fn guest_program_rejects_a_witness_whose_leaf_the_agreement_does_not_hold() {
    // The inclusion gate inside the VM: the witness is not under the
    // signature, so a dishonest prover may swap its clauseData hash; the
    // leaf it names is then no leaf of the signed agreement, and the batch
    // must die.
    let mut input = figaro_kernel::kernel::guest_input(&build_canonical_batch_input())
        .expect("the canonical batch's witness");
    match &mut input.operations[1] {
        KernelOp::AttestAsSeller { proof, .. } => {
            proof.clause_data_hash = keccak256(b"a clause the agreement does not hold")
        }
        other => panic!("expected op[1] to be AttestAsSeller, got {other:?}"),
    }
    // The cause: the leaf the witness names is not under the signed agreement.
    let refusal = host_refusal(&input);
    assert!(
        matches!(refusal, KernelError::InvalidInclusionProof),
        "expected InvalidInclusionProof, got {refusal:?}"
    );

    let elf = sp1_sdk::include_elf!("figaro-prover");
    let client = ProverClient::builder().mock().build().await;
    let mut stdin = SP1Stdin::new();
    stdin.write(&input);
    let (public_values, _report) = client
        .execute(elf, stdin)
        .await
        .expect("mock executor must finish");

    assert!(
        public_values.as_slice().is_empty(),
        "a leaf the agreement does not hold must abort the guest before any commitment",
    );
}
