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
use figaro_kernel::eip712::{
    commitment_struct_hash, domain_separator, resolve_struct_hash, typed_data_hash,
};
use figaro_kernel::kernel::{apply_batch_with_state, provenance_leaf_bytes};
use figaro_kernel::state::KernelState;
use figaro_kernel::types::{
    BatchInput, Commitment, KernelError, KernelOp, KernelStateSnapshot, PublicValues, UsageClaim,
    UsageProvenance,
};
use figaro_prove_test::{
    build_canonical_batch_input, make_signing_key, sign_commitment, sign_digest, BUYER, BUYER_KEY,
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
async fn guest_program_executes_canonical_batch() {
    let input = build_canonical_batch_input();
    let pv_bytes = execute_guest(&input).await;
    let pv = PublicValues::abi_decode(pv_bytes.as_slice()).expect("decode public values");

    assert_eq!(pv.chain_id, CHAIN_ID);
    assert_eq!(pv.verifying_contract, CORE);
    // The genesis root is whatever the empty mirror state hashes to —
    // recomputed on the host, never a stored constant. The deploy wiring
    // pins the same value when the verifier lands on-chain.
    assert_eq!(
        pv.prev_state_root,
        KernelState::new().compute_root(),
        "prev root must be the empty-state genesis root",
    );
    assert_ne!(pv.prev_state_root, pv.new_state_root, "state must advance");
    assert_ne!(
        pv.attestation_events_hash,
        B256::ZERO,
        "attestation events must be hashed"
    );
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

    assert_eq!(guest_pv.prev_state_root, host_pv.prev_state_root);
    assert_eq!(guest_pv.new_state_root, host_pv.new_state_root);
    assert_eq!(guest_pv.token_ops_hash, host_pv.token_ops_hash);
    assert_eq!(
        guest_pv.attestation_events_hash,
        host_pv.attestation_events_hash
    );
    assert_eq!(guest_pv.usage_accrual_hash, host_pv.usage_accrual_hash);
    assert_eq!(guest_pv.operations_hash, host_pv.operations_hash);

    // And it gave one use for the process it resolved — asserted here
    // because "field for field" above is only as strong as the batch it runs
    // on: no uses would make `usage_accrual_hash` agree trivially.
    assert_eq!(
        host_events.uses.len(),
        1,
        "the canonical batch gives one use"
    );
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
        let digest = typed_data_hash(
            &domain_separator(CHAIN_ID, CORE),
            &commitment_struct_hash(commitment),
        );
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

// ── A first order's claim inside the VM ──────────────────────────────

/// A leaf of the agreement format, `keccak256(keccak256(key ‖ content))` — the
/// provenance leaf under `checkoutHash`.
fn format_leaf(key: &B256, content: &B256) -> B256 {
    let mut preimage = [0u8; 64];
    preimage[..32].copy_from_slice(key.as_slice());
    preimage[32..].copy_from_slice(content.as_slice());
    keccak256(keccak256(preimage))
}

/// One first order whose agreement's lone leaf is the provenance leaf naming
/// an agreement and a process design; committed and resolved in the batch,
/// then claimed with its provenance. With `names_the_committed_design`
/// false, the claim names another process design than the leaf.
fn provenance_batch(names_the_committed_design: bool) -> BatchInput {
    let buyer_key = make_signing_key(BUYER_KEY);
    let seller_key = make_signing_key(SELLER1_KEY);
    let domain = domain_separator(CHAIN_ID, CORE);
    let provenance_key = keccak256(b"figaro-agreement-provenance");

    let agreement = keccak256(b"an-agreement");
    let process_design = keccak256(b"a-process-design");
    let claimed = if names_the_committed_design {
        process_design
    } else {
        keccak256(b"another-process-design")
    };

    let clause_data_hash = keccak256(provenance_leaf_bytes(&agreement, &process_design));
    let order = Commitment {
        process_id: B256::ZERO,
        buyer: BUYER,
        seller: SELLER1,
        token: TOKEN,
        payment: U256::from(100u64),
        running_total: U256::from(100u64),
        checkout_hash: format_leaf(&provenance_key, &clause_data_hash),
        salt: U256::from(77u64),
        commit_deadline: U256::from(2000u64),
    };
    let process_id = typed_data_hash(&domain, &commitment_struct_hash(&order));
    let resolve_sig = sign_digest(
        &buyer_key,
        &typed_data_hash(&domain, &resolve_struct_hash(&process_id, &order.payment)),
    );

    BatchInput {
        chain_id: CHAIN_ID,
        verifying_contract: CORE,
        block_timestamp: 1000,
        operations: vec![
            KernelOp::Commit {
                commitment: order.clone(),
                buyer_sig: sign_commitment(&order, &domain, &buyer_key),
                seller_sig: sign_commitment(&order, &domain, &seller_key),
            },
            KernelOp::Resolve {
                process_id,
                running_total: order.payment,
                commitments: vec![order.clone()],
                buyer_sig: resolve_sig,
            },
        ],
        prev_state: KernelStateSnapshot {
            processes: vec![],
            order_status: vec![],
        },
        usage_claims: vec![UsageClaim {
            order,
            provenance: Some(UsageProvenance {
                agreement_hash: agreement,
                process_design_hash: claimed,
                inclusion_proof: vec![],
            }),
        }],
        usage_period: 0,
    }
}

#[tokio::test]
async fn guest_names_the_first_order_s_process_design_as_the_host_does() {
    let input = provenance_batch(true);
    let (host_pv, _positions, host_events, _) =
        apply_batch_with_state(&input).expect("the relay's native run");
    assert_eq!(host_events.uses.len(), 1);
    assert_eq!(
        host_events.uses[0].process_design_hash,
        keccak256(b"a-process-design")
    );

    let pv_bytes = execute_guest(&input).await;
    assert_eq!(
        pv_bytes.as_slice(),
        host_pv.abi_encode().as_slice(),
        "the guest commits the host's public values, accrual hash included"
    );
}

#[tokio::test]
async fn guest_refuses_a_provenance_naming_another_process_design() {
    let input = provenance_batch(false);
    match apply_batch_with_state(&input) {
        Err(KernelError::UsageInvalidInclusionProof) => {}
        Err(other) => {
            panic!("the host refuses it: expected UsageInvalidInclusionProof, got {other:?}")
        }
        Ok(_) => panic!("the host applied a provenance naming another process design"),
    }
    // The witness of the valid twin batch (the same entries), carrying the
    // claim naming another process design.
    let mut guest = figaro_kernel::kernel::guest_input(&provenance_batch(true))
        .expect("the twin batch's witness");
    guest.usage_claims = input.usage_claims;
    let refusal = host_refusal(&guest);
    assert!(
        matches!(refusal, KernelError::UsageInvalidInclusionProof),
        "expected UsageInvalidInclusionProof, got {refusal:?}"
    );
    let pv_bytes = execute_guest_input(&guest).await;
    assert!(
        pv_bytes.as_slice().is_empty(),
        "a failed provenance proof aborts the guest before any commitment"
    );
}
