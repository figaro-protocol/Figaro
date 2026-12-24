//! Reusable test-fixture builders for the figaro-prover guest program.
//!
//! `build_canonical_batch_input` produces a comprehensive end-to-end batch
//! (commit → seller attest → buyer attest → resolve) that the SP1 mock or
//! real prover can execute against the guest program in `../program`.
//!
//! Used by:
//! - `src/main.rs` — the manual prove-test exerciser (`cargo run -p
//!   figaro-prove-test --release`), which runs the batch through mock
//!   then optionally real CPU proving.
//! - `tests/guest_program.rs` — `cargo test -p figaro-prove-test`,
//!   which runs the same batch through mock execution as part of the
//!   normal Rust test suite. Catches guest-program drift without
//!   requiring the full real-proof CPU budget.
//!
//! `execute_guest` is the one mock run of the guest those two and the cycle
//! measurement (`examples/guest_cycles.rs`) share.
//!
//! The guest reads no clause: an attestation carries the clause key, the
//! committed clauseData's hash and the inclusion proof, as the coordinator
//! takes them. The builder loads the canonical spec from `clauses/` on the
//! host only to derive the clause key, `keccak256` of those bytes.

use alloy_primitives::{keccak256, B256, U256};

use figaro_kernel::eip712::*;
use figaro_kernel::kernel::format_leaf;
use figaro_kernel::types::*;
use figaro_test_support::{
    domain, empty_snapshot, load_spec_json, make_signing_key, sign_commitment, sign_digest,
    sign_resolve, signed_commit, BUYER, BUYER_KEY, CHAIN_ID, CORE, SELLER1, SELLER1_KEY, TOKEN,
};

/// The committed agreement clause this batch attests against — the
/// canonical-JSON clauseData for the figaro-modalities clause.
pub const CLAUSE_DATA: &str = r#"{"modality":"delivery"}"#;

// ── Canonical batch builder ──────────────────────────────────────────

/// Construct the canonical end-to-end batch the guest program exercises:
/// commit → seller attest (a runtime witness's fingerprint) → buyer attest
/// (the committed clauseData's fingerprint) → resolve. Each attestation
/// carries the committed clauseData's hash and its inclusion proof, the
/// coordinator's arguments, and the guest checks the leaf's inclusion.
///
/// Attestations precede the resolve because the evidence window closes at
/// resolution (the mirror's OrderAlreadyResolved gate). The single-clause
/// agreement makes `checkout_hash` the lone clause leaf, so both
/// inclusion proofs are empty.
pub fn build_canonical_batch_input() -> BatchInput {
    build_batch_input_of(1)
}

/// The canonical batch repeated over `processes` processes: each its own
/// commit, seller attestation, buyer attestation and resolve, four operations
/// in all. The processes differ by the commitment's
/// salt alone (42 for the first, as the canonical batch has it), so
/// `build_batch_input_of(1)` is the canonical batch, and
/// `build_batch_input_of(25)` holds the hundred operations a relay's batch
/// is cut at by default (`MAX_BATCH_OPS`).
pub fn build_batch_input_of(processes: usize) -> BatchInput {
    let buyer_key = make_signing_key(BUYER_KEY);
    let seller1_key = make_signing_key(SELLER1_KEY);
    let domain = domain();

    // The clause key: keccak256 of the canonical spec's bytes.
    let clause_key = keccak256(load_spec_json("figaro-modalities").as_bytes());

    // The seller's content_ref: the fingerprint of a runtime witness the
    // seller holds. The guest re-emits it as signed and reads nothing behind it.
    let witness_content_ref = keccak256(b"the seller's runtime witness of the canonical batch");

    // The buyer's content_ref: keccak256 of the committed clauseData bytes,
    // the clause leaf's fingerprint as well.
    let re_assert_content_ref = keccak256(CLAUSE_DATA.as_bytes());

    // Single-clause agreement: checkout_hash IS the lone clause leaf, the
    // agreement format's leaf over the clause key and the clauseData's hash.
    let agreement_leaf = format_leaf(&clause_key, &re_assert_content_ref);

    let mut operations = Vec::with_capacity(processes * 4);
    for i in 0..processes {
        let root = Commitment {
            process_id: B256::ZERO,
            buyer: BUYER,
            seller: SELLER1,
            token: TOKEN,
            payment: U256::from(100_000_000_000_000_000_000u128),
            running_total: U256::from(100_000_000_000_000_000_000u128),
            checkout_hash: agreement_leaf,
            salt: U256::from(42u64 + i as u64),
            commit_deadline: U256::from(2000u64),
        };

        let root_buyer_sig = sign_commitment(&root, &domain, &buyer_key);
        let root_seller_sig = sign_commitment(&root, &domain, &seller1_key);

        let root_struct_hash = commitment_struct_hash(&root);
        let process_id = typed_data_hash(&domain, &root_struct_hash);
        let order_hash = compute_order_hash(&process_id, &root_struct_hash);

        let resolve_sig = sign_resolve(&process_id, &root.payment, &domain, &buyer_key);

        let attest_struct =
            attest_seller_struct_hash(&order_hash, &clause_key, 0, &witness_content_ref);
        let attest_sig = sign_digest(&seller1_key, &typed_data_hash(&domain, &attest_struct));

        let buyer_attest_struct = attest_buyer_struct_hash(
            &process_id,
            &order_hash,
            &clause_key,
            0,
            &re_assert_content_ref,
        );
        let buyer_attest_sig =
            sign_digest(&buyer_key, &typed_data_hash(&domain, &buyer_attest_struct));

        // Attestations precede the resolve: the evidence window closes at
        // resolution.
        operations.push(KernelOp::Commit {
            commitment: root.clone(),
            buyer_sig: root_buyer_sig,
            seller_sig: root_seller_sig,
        });
        operations.push(KernelOp::AttestAsSeller {
            target: root.clone(),
            clause_id: clause_key,
            stage: 0,
            content_ref: witness_content_ref,
            seller_sig: attest_sig,
            proof: AttestationWitness {
                clause_data_hash: keccak256(CLAUSE_DATA.as_bytes()),
                inclusion_proof: vec![],
            },
        });
        operations.push(KernelOp::AttestAsBuyer {
            target: root.clone(),
            clause_id: clause_key,
            stage: 0,
            content_ref: re_assert_content_ref,
            buyer_sig: buyer_attest_sig,
            proof: AttestationWitness {
                clause_data_hash: keccak256(CLAUSE_DATA.as_bytes()),
                inclusion_proof: vec![],
            },
        });
        operations.push(KernelOp::Resolve {
            process_id,
            running_total: root.payment,
            commitments: vec![root],
            buyer_sig: resolve_sig,
        });
    }

    BatchInput {
        chain_id: CHAIN_ID,
        verifying_contract: CORE,
        block_timestamp: 1000,
        operations,
        prev_state: empty_snapshot(),
    }
}

/// The canonical batch's order: the commitment its first operation commits.
/// A test that needs an order of its own changes a field of this one and
/// signs it with [`signed_commit_of`].
pub fn canonical_commitment() -> Commitment {
    match build_canonical_batch_input().operations.swap_remove(0) {
        KernelOp::Commit { commitment, .. } => commitment,
        other => panic!("the canonical batch opens with a commit, got {other:?}"),
    }
}

/// `c` as a commit signed by both parties of the canonical batch (the buyer's
/// and the first seller's keys) under the canonical domain: the relay's tests'
/// one builder of a signed commit of their own.
pub fn signed_commit_of(c: &Commitment) -> KernelOp {
    signed_commit(c, BUYER_KEY, SELLER1_KEY)
}

// ── The guest, run on the host ───────────────────────────────────────

/// The guest program's ELF, as this crate's build script built it.
pub fn guest_elf() -> sp1_sdk::Elf {
    sp1_sdk::include_elf!("figaro-prover")
}

/// `guest` as the guest reads it from SP1's stdin.
pub fn guest_stdin(guest: &GuestInput) -> sp1_sdk::SP1Stdin {
    let mut stdin = sp1_sdk::SP1Stdin::new();
    stdin.write(guest);
    stdin
}

/// Run the guest on `guest` in SP1's mock executor, with no proof: the public
/// values it committed (none when the guest aborted) and the run's report.
pub async fn execute_guest(
    guest: &GuestInput,
) -> (sp1_sdk::SP1PublicValues, sp1_sdk::ExecutionReport) {
    use sp1_sdk::Prover;
    sp1_sdk::ProverClient::builder()
        .mock()
        .build()
        .await
        .execute(guest_elf(), guest_stdin(guest))
        .await
        .expect("guest execution failed")
}

/// The canonical seller attestation (`build_canonical_batch_input`'s second
/// operation) in the wallet-code form under `role`, carrying
/// `authorization`: the relay's tests' one builder of a wallet-code
/// attestation.
pub fn wallet_code_attestation_of(role: AttesterRole, authorization: &[u8]) -> KernelOp {
    let KernelOp::AttestAsSeller {
        target,
        clause_id,
        stage,
        content_ref,
        proof,
        ..
    } = build_canonical_batch_input().operations[1].clone()
    else {
        panic!("the canonical batch's second operation is the seller's attestation")
    };
    KernelOp::AttestByWalletCode {
        role,
        target,
        clause_id,
        stage,
        content_ref,
        authorization: alloy_primitives::Bytes::copy_from_slice(authorization),
        proof,
    }
}
