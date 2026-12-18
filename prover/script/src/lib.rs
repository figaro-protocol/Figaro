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
//! The guest reads no clause: an attestation carries the clause key, the
//! committed clauseData's hash and the inclusion proof, as the coordinator
//! takes them. The builder loads the canonical spec from `clauses/` on the
//! host only to derive the clause key, `keccak256` of those bytes.

use alloy_primitives::{address, keccak256, Address, B256, U256};
use k256::ecdsa::SigningKey;

pub mod canonical;
pub use canonical::canonicalize;

use figaro_kernel::eip712::*;
use figaro_kernel::types::*;

// ── Canonical test fixtures (mirror parity tests) ────────────────────

pub const BUYER_KEY: u64 = 0xB0B;
pub const SELLER1_KEY: u64 = 0x5E11;

pub const BUYER: Address = address!("0376AAc07Ad725E01357B1725B5ceC61aE10473c");
pub const SELLER1: Address = address!("Ad29D7a8aD3639F97798c768202F27C1dE81DC55");
pub const TOKEN: Address = address!("5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f");
pub const CORE: Address = address!("2e234DAe75C793f67A35089C9d99245E1C58470b");
pub const CHAIN_ID: u64 = 31337;

/// The committed agreement clause this batch attests against — the
/// canonical-JSON clauseData for the figaro-modalities clause.
pub const CLAUSE_DATA: &str = r#"{"modality":"delivery"}"#;

// ── Signing helpers ──────────────────────────────────────────────────

pub fn make_signing_key(secret: u64) -> SigningKey {
    let mut bytes = [0u8; 32];
    bytes[24..].copy_from_slice(&secret.to_be_bytes());
    SigningKey::from_bytes((&bytes).into()).unwrap()
}

pub fn sign_digest(key: &SigningKey, digest: &B256) -> Signature {
    use k256::ecdsa::{signature::hazmat::PrehashSigner, RecoveryId};
    let (sig, recid): (k256::ecdsa::Signature, RecoveryId) =
        key.sign_prehash(digest.as_slice()).unwrap();
    let sig_bytes = sig.to_bytes();
    Signature {
        v: recid.to_byte() + 27,
        r: B256::from_slice(&sig_bytes[..32]),
        s: B256::from_slice(&sig_bytes[32..]),
    }
}

pub fn sign_commitment(c: &Commitment, domain: &B256, key: &SigningKey) -> Signature {
    let struct_hash = commitment_struct_hash(c);
    let digest = typed_data_hash(domain, &struct_hash);
    sign_digest(key, &digest)
}

/// A resolve of `process_id` at `running_total`, signed by `key` under
/// `domain` (the `ResolveProcess` digest the Core recovers the buyer from).
pub fn sign_resolve(
    process_id: &B256,
    running_total: &U256,
    domain: &B256,
    key: &SigningKey,
) -> Signature {
    sign_digest(
        key,
        &typed_data_hash(domain, &resolve_struct_hash(process_id, running_total)),
    )
}

/// The EIP-712 domain of the canonical deployment (`CHAIN_ID`, `CORE`).
pub fn domain() -> B256 {
    domain_separator(CHAIN_ID, CORE)
}

/// The state before any batch: no process and no order.
pub fn empty_snapshot() -> KernelStateSnapshot {
    KernelStateSnapshot {
        processes: vec![],
        order_status: vec![],
    }
}

/// The repository's root, two levels above this crate.
pub fn repo_root() -> std::path::PathBuf {
    let mut p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    p.pop(); // prover/
    p.pop(); // repo root
    p
}

// ── Witness-spec loading (host-side; the guest sees only the bytes) ──

/// Load a clause's spec from `clauses/` at the repo root as the witness
/// carries it: the canonical serialization of the spec without its
/// top-level `block` — the bytes its clause key hashes (the SDK's
/// `clauseKeyPreimage`).
pub fn load_spec_json(clause_id_str: &str) -> String {
    let p = repo_root()
        .join("clauses")
        .join(format!("{clause_id_str}.json"));
    let raw = std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("read {}: {e}", p.display()));
    let mut value: serde_json::Value = serde_json::from_str(&raw).expect("spec JSON");
    if let Some(spec) = value.as_object_mut() {
        spec.remove("block");
    }
    canonicalize(&value)
}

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
/// in all, and one usage claim. The processes differ by the commitment's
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

    // Single-clause agreement: checkout_hash IS the lone clause leaf
    // keccak256(keccak256(clauseKey ++ keccak256(clauseData))) — double-
    // hashed for leaf/node domain separation.
    let mut leaf_preimage = [0u8; 64];
    leaf_preimage[..32].copy_from_slice(clause_key.as_slice());
    leaf_preimage[32..].copy_from_slice(re_assert_content_ref.as_slice());
    let agreement_leaf = keccak256(keccak256(leaf_preimage));

    let mut operations = Vec::with_capacity(processes * 4);
    // Designer rewards: one usage claim for each process this batch resolves,
    // through its one order. A claim is proved against the POST-state, which
    // is why an order committed and resolved inside one batch can still be
    // counted by it. The single-clause agreement carries no provenance leaf,
    // so the claim names no process design: the counter counts it under the
    // attribution it stored, or skips it. A first order's claim naming its
    // process design is exercised in `tests/guest_program.rs`.
    let mut usage_claims = Vec::with_capacity(processes);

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
            commitments: vec![root.clone()],
            buyer_sig: resolve_sig,
        });
        usage_claims.push(UsageClaim {
            order: root,
            provenance: None,
        });
    }

    BatchInput {
        chain_id: CHAIN_ID,
        verifying_contract: CORE,
        block_timestamp: 1000,
        operations,
        prev_state: empty_snapshot(),
        usage_claims,
        usage_period: 0,
    }
}

/// `c` as a commit signed by both parties of the canonical batch (the buyer's
/// and the first seller's keys) under the canonical domain: the relay's tests'
/// one builder of a signed commit of their own.
pub fn signed_commit_of(c: &Commitment) -> KernelOp {
    let domain = domain();
    KernelOp::Commit {
        commitment: c.clone(),
        buyer_sig: sign_commitment(c, &domain, &make_signing_key(BUYER_KEY)),
        seller_sig: sign_commitment(c, &domain, &make_signing_key(SELLER1_KEY)),
    }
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
