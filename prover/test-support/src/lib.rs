//! The Rust tests' one home for the parity keys, the Foundry deployment they
//! sign for, the signing helpers, the fixture reader, and the canonical form
//! of a clause spec.
//!
//! The rules crate's integration tests (`prover/lib/tests/`, through
//! `figaro-kernel`'s dev-dependency on this crate), the prove-test harness
//! (`figaro-prove-test`, which re-exports what its batches are built from)
//! and the relay's tests all sign with these. It is a crate of its own
//! because the rules crate's tests cannot depend on the harness, which pulls
//! `sp1-sdk`.

use alloy_primitives::{address, keccak256, Address, B256, U256};
use k256::ecdsa::SigningKey;

use figaro_kernel::eip712::{
    commitment_struct_hash, domain_separator, resolve_digest, typed_data_hash,
};
use figaro_kernel::types::{Commitment, KernelOp, KernelStateSnapshot, Signature};

// ── The parity keys and the Foundry deployment they sign for ─────────

/// The secrets the Foundry parity tests sign with (`vm.addr`).
pub const BUYER_KEY: u64 = 0xB0B;
pub const SELLER1_KEY: u64 = 0x5E11;
pub const SELLER2_KEY: u64 = 0x5E12;
pub const SELLER3_KEY: u64 = 0x5E13;

/// The wallets those secrets derive (`vm.addr`), pinned so a key and its
/// address are two independent statements (`a_parity_key_recovers_its_pinned_address`
/// in `prover/lib/tests/parity.rs` holds them to the rules crate's signer
/// recovery).
pub const BUYER: Address = address!("0376AAc07Ad725E01357B1725B5ceC61aE10473c");
pub const SELLER1: Address = address!("Ad29D7a8aD3639F97798c768202F27C1dE81DC55");
pub const SELLER2: Address = address!("C22667C5926d1C9af6C0fa8Cedc4ea3e489F6F70");

/// Foundry's deterministic deployments in the parity tests.
pub const TOKEN: Address = address!("5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f");
pub const CORE: Address = address!("2e234DAe75C793f67A35089C9d99245E1C58470b");
pub const CHAIN_ID: u64 = 31337;

/// The repository's root, two levels above this crate.
pub fn repo_root() -> std::path::PathBuf {
    let mut p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    p.pop(); // prover/
    p.pop(); // repo root
    p
}

// ── Fixtures ────────────────────────────────────────────────────────

/// The JSON file at `path`.
pub fn read_json(path: &std::path::Path) -> serde_json::Value {
    let text =
        std::fs::read_to_string(path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{} is not JSON: {e}", path.display()))
}

/// A JSON fixture under `test/fixtures/`, by its file name.
pub fn fixture(name: &str) -> serde_json::Value {
    read_json(&repo_root().join("test/fixtures").join(name))
}

// ── Clause specs ────────────────────────────────────────────────────

pub mod canonical;
pub use canonical::canonicalize;

/// Load a clause's spec from `clauses/` at the repo root as the witness
/// carries it: the canonical serialization of the spec without its
/// top-level `block` — the bytes its clause key hashes (the SDK's
/// `clauseKeyPreimage`). `prover/script/tests/clause_keys.rs` holds every
/// spec's result to the SDK's key.
pub fn load_spec_json(clause_id_str: &str) -> String {
    let mut value = read_json(
        &repo_root()
            .join("clauses")
            .join(format!("{clause_id_str}.json")),
    );
    if let Some(spec) = value.as_object_mut() {
        spec.remove("block");
    }
    canonicalize(&value)
}

// ── Keys and signatures ─────────────────────────────────────────────

/// The EIP-712 domain of the parity deployment (`CHAIN_ID`, `CORE`).
pub fn domain() -> B256 {
    domain_separator(CHAIN_ID, CORE)
}

/// The signing key of `secret`, the secret as a big-endian 32-byte scalar.
pub fn make_signing_key(secret: u64) -> SigningKey {
    let mut bytes = [0u8; 32];
    bytes[24..].copy_from_slice(&secret.to_be_bytes());
    SigningKey::from_bytes((&bytes).into()).unwrap()
}

/// The wallet a key signs for, derived from its public key.
pub fn key_address(key: &SigningKey) -> Address {
    let pubkey = key.verifying_key().to_encoded_point(false);
    Address::from_slice(&keccak256(&pubkey.as_bytes()[1..])[12..])
}

/// `digest` signed by `key`, as a 65-byte `r ‖ s ‖ v` signature with `v` 27
/// or 28.
pub fn sign_digest(key: &SigningKey, digest: &B256) -> Signature {
    use k256::ecdsa::{signature::hazmat::PrehashSigner, RecoveryId};
    let (sig, recid): (k256::ecdsa::Signature, RecoveryId) =
        key.sign_prehash(digest.as_slice()).unwrap();
    let bytes = sig.to_bytes();
    Signature {
        v: recid.to_byte() + 27,
        r: B256::from_slice(&bytes[..32]),
        s: B256::from_slice(&bytes[32..]),
    }
}

/// `digest` signed by the key of `secret`.
pub fn sign(secret: u64, digest: &B256) -> Signature {
    sign_digest(&make_signing_key(secret), digest)
}

/// `c` signed by `key` under `domain` (the `Commitment` digest).
pub fn sign_commitment(c: &Commitment, domain: &B256, key: &SigningKey) -> Signature {
    sign_digest(key, &typed_data_hash(domain, &commitment_struct_hash(c)))
}

/// `c` as a commit signed by the keys of `buyer_secret` and `seller_secret`
/// under the parity deployment's domain.
pub fn signed_commit(c: &Commitment, buyer_secret: u64, seller_secret: u64) -> KernelOp {
    let digest = typed_data_hash(&domain(), &commitment_struct_hash(c));
    KernelOp::Commit {
        commitment: c.clone(),
        buyer_sig: sign(buyer_secret, &digest),
        seller_sig: sign(seller_secret, &digest),
    }
}

/// A resolve of `process_id` at `running_total`, signed by `key` under
/// `domain` (the `ResolveProcess` digest the Core recovers the buyer from).
pub fn sign_resolve(
    process_id: &B256,
    running_total: &U256,
    domain: &B256,
    key: &SigningKey,
) -> Signature {
    sign_digest(key, &resolve_digest(domain, process_id, running_total))
}

// ── The agreement's provenance leaf ─────────────────────────────────

/// The reserved key of the agreement's provenance leaf: a constant of the
/// agreement format (`PROVENANCE_LEAF_KEY`, `sdk/src/agreement.ts`), never a
/// clause key.
pub fn provenance_leaf_key() -> B256 {
    keccak256(b"figaro-agreement-provenance")
}

/// The provenance leaf's canonical JSON over both keys, as the tests write
/// it: `prover/lib/tests/merkle_parity.rs` holds it to the SDK's bytes.
pub fn provenance_leaf_bytes(agreement_hash: &B256, process_design_hash: &B256) -> Vec<u8> {
    format!(
        "{{\"agreementHash\":\"{agreement_hash:#x}\",\"processDesignHash\":\"{process_design_hash:#x}\"}}"
    )
    .into_bytes()
}

/// The state before any batch: no process and no order.
pub fn empty_snapshot() -> KernelStateSnapshot {
    KernelStateSnapshot {
        processes: vec![],
        order_status: vec![],
    }
}
