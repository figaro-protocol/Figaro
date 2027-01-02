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
//!
//! The order, its signatures, the attestations, the resolve and the batch
//! around them are `figaro_test_support`'s builders, which the rules crate's
//! tests and the relay's tests build theirs with too.

use alloy_primitives::{keccak256, B256, U256};

use figaro_kernel::kernel::derive_commitment_ids;
use figaro_kernel::types::*;
use figaro_test_support::{
    batch, domain, ether, load_spec_json, make_signing_key, root_order, signed_attestation,
    signed_commit, signed_resolve, single_clause_agreement, single_clause_witness, BUYER_KEY,
    CLAUSE_DATA, SELLER1_KEY,
};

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

/// The canonical batch as the guest reads it: its operations with the witness
/// the kernel builds for them.
pub fn canonical_guest_input() -> GuestInput {
    figaro_kernel::kernel::guest_input(&build_canonical_batch_input())
        .expect("the canonical batch's witness")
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
    // agreement format's leaf over the clause key and the clauseData's hash
    // (`CLAUSE_DATA`, the canonical-JSON clauseData for the figaro-modalities
    // clause).
    let agreement_leaf = single_clause_agreement(&clause_key);

    let mut operations = Vec::with_capacity(processes * 4);
    for i in 0..processes {
        let root = root_order(ether(100), agreement_leaf, 42 + i as u64);
        let (_, process_id) = derive_commitment_ids(&domain, &root);

        // Attestations precede the resolve: the evidence window closes at
        // resolution.
        operations.push(signed_commit_of(&root));
        operations.push(signed_attestation(
            AttesterRole::Seller,
            &root,
            clause_key,
            0,
            witness_content_ref,
            single_clause_witness(),
            (&domain, &seller1_key),
        ));
        operations.push(signed_attestation(
            AttesterRole::Buyer,
            &root,
            clause_key,
            0,
            re_assert_content_ref,
            single_clause_witness(),
            (&domain, &buyer_key),
        ));
        operations.push(signed_resolve(
            process_id,
            root.payment,
            vec![root],
            &domain,
            &buyer_key,
        ));
    }

    batch(operations)
}

/// The canonical batch's first operation: its commit, signed by both parties.
pub fn canonical_commit() -> KernelOp {
    build_canonical_batch_input().operations.swap_remove(0)
}

/// The canonical batch's order: the commitment its first operation commits.
/// A test that needs an order of its own changes a field of this one and
/// signs it with [`signed_commit_of`].
pub fn canonical_commitment() -> Commitment {
    match canonical_commit() {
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

/// The resolve of `process_id` at `running_total` over `commitments` in the
/// wallet-code form, its authorization the bytes `guardian-approval`: the
/// relay's tests' one builder of a wallet-code resolve.
pub fn wallet_code_resolve_of(
    process_id: B256,
    running_total: U256,
    commitments: Vec<Commitment>,
) -> KernelOp {
    KernelOp::ResolveByWalletCode {
        process_id,
        running_total,
        commitments,
        authorization: alloy_primitives::Bytes::from_static(b"guardian-approval"),
    }
}
