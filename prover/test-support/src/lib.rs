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
use figaro_kernel::kernel::{attest_digest, derive_commitment_ids, format_leaf};
use figaro_kernel::types::{
    AttestationWitness, AttesterRole, BatchInput, Commitment, KernelOp, KernelStateSnapshot,
    Signature,
};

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

// ── A committed file held to what this build writes ────────────────

/// The environment variable that makes a fixture-comparing test write its
/// fixture before it compares: `FIGARO_WRITE_FIXTURES=1 cargo test -p
/// <crate> --test <file>`.
pub const WRITE_FIXTURES: &str = "FIGARO_WRITE_FIXTURES";

/// Hold the committed JSON file at `path` to `produced`, what this build
/// writes: a drift between the two fails. With `FIGARO_WRITE_FIXTURES=1` the
/// file is first rewritten from `produced`, so the same test is the
/// generator; the comparison then still runs. Under CI (`CI` set) the
/// variable fails the test: a run that wrote the file would compare this
/// build with itself, and the independent check of the committed bytes is
/// the other side's (Foundry's, or the SDK's).
pub fn committed_json_is(path: &std::path::Path, produced: &serde_json::Value) {
    if std::env::var(WRITE_FIXTURES).as_deref() == Ok("1") {
        assert!(
            std::env::var_os("CI").is_none(),
            "{WRITE_FIXTURES}=1 under CI would compare {} with the build that wrote it",
            path.display()
        );
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)
                .unwrap_or_else(|e| panic!("create {}: {e}", dir.display()));
        }
        std::fs::write(path, serde_json::to_string_pretty(produced).unwrap() + "\n")
            .unwrap_or_else(|e| panic!("write {}: {e}", path.display()));
    }
    assert_eq!(
        &read_json(path),
        produced,
        "{} drifted from what this build produces: rewrite it with {WRITE_FIXTURES}=1",
        path.display()
    );
}

/// `committed_json_is` for a fixture under `test/fixtures/`, by its file name.
pub fn committed_fixture_is(name: &str, produced: &serde_json::Value) {
    committed_json_is(&repo_root().join("test/fixtures").join(name), produced);
}

// ── Values ──────────────────────────────────────────────────────────

/// `n` tokens of 18 decimals, in the token's smallest unit.
pub fn ether(n: u64) -> U256 {
    U256::from(n) * U256::from(1_000_000_000_000_000_000u64)
}

// ── The single-clause agreement ─────────────────────────────────────

/// The clauseData the tests' single-clause agreement commits under the
/// figaro-modalities clause, as canonical JSON.
pub const CLAUSE_DATA: &str = r#"{"modality":"delivery"}"#;

/// The agreement of one leaf, `CLAUSE_DATA` under `clause_key`: an order
/// that commits it carries this leaf as its `checkout_hash`, and the leaf's
/// inclusion proof is empty.
pub fn single_clause_agreement(clause_key: &B256) -> B256 {
    format_leaf(clause_key, &keccak256(CLAUSE_DATA.as_bytes()))
}

/// The witness of that agreement's one leaf, as the coordinator takes it:
/// the committed clauseData's hash and an empty inclusion proof.
pub fn single_clause_witness() -> AttestationWitness {
    AttestationWitness {
        clause_data_hash: keccak256(CLAUSE_DATA.as_bytes()),
        inclusion_proof: vec![],
    }
}

// ── Orders ──────────────────────────────────────────────────────────

/// A root order from the parity buyer to its first seller in the parity
/// token, live until block time 2000, signed over its own payment.
pub fn root_order(payment: U256, checkout_hash: B256, salt: u64) -> Commitment {
    Commitment {
        process_id: B256::ZERO,
        buyer: BUYER,
        seller: SELLER1,
        token: TOKEN,
        payment,
        running_total: payment,
        checkout_hash,
        salt: U256::from(salt),
        commit_deadline: U256::from(2000u64),
    }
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
    point_address(&key.verifying_key().to_encoded_point(false))
}

/// The wallet of a public key, from its uncompressed point: the last twenty
/// bytes of the hash of its two coordinates.
pub fn point_address(uncompressed: &k256::EncodedPoint) -> Address {
    Address::from_slice(&keccak256(&uncompressed.as_bytes()[1..])[12..])
}

/// The wallet the key of `secret` signs for. `BUYER`, `SELLER1` and `SELLER2`
/// are pinned above; this is for a secret with no pinned wallet.
pub fn address_of(secret: u64) -> Address {
    key_address(&make_signing_key(secret))
}

/// The signing key of each of `secrets`, by the wallet it signs for.
pub fn keyring(secrets: &[u64]) -> std::collections::BTreeMap<Address, SigningKey> {
    secrets
        .iter()
        .map(|secret| {
            let key = make_signing_key(*secret);
            (key_address(&key), key)
        })
        .collect()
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

/// A signature of zeros, which recovers nobody: the placeholder of an
/// operation whose signature the code under test never reads.
pub fn zero_signature() -> Signature {
    Signature {
        v: 27,
        r: B256::ZERO,
        s: B256::ZERO,
    }
}

/// The order of secp256k1's group, written out: the twin below is made
/// without the signing library's own scalar arithmetic.
const SECP256K1_N: U256 = U256::from_be_slice(&[
    0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE,
    0xBA, 0xAE, 0xDC, 0xE6, 0xAF, 0x48, 0xA0, 0x3B, 0xBF, 0xD2, 0x5E, 0x8C, 0xD0, 0x36, 0x41, 0x41,
]);

/// The high-s twin of the low-s `sig`: `(r, n − s, 55 − v)`, the other
/// signature of the same digest by the same key. Holds that `sig` is low-s
/// (`s` at most `n / 2`) and the twin high-s.
pub fn high_s_twin(sig: &Signature) -> Signature {
    let s = U256::from_be_bytes(sig.s.0);
    assert!(s <= SECP256K1_N >> 1, "the signature given is low-s");
    let twin = SECP256K1_N - s;
    assert!(twin > SECP256K1_N >> 1, "its twin is high-s");
    Signature {
        v: 55 - sig.v,
        r: sig.r,
        s: B256::from(twin.to_be_bytes::<32>()),
    }
}

/// The EIP-712 digest of `c` under `domain`, which both parties of a commit
/// sign; a root order's process id as well.
pub fn commitment_digest(c: &Commitment, domain: &B256) -> B256 {
    typed_data_hash(domain, &commitment_struct_hash(c))
}

/// `c` signed by `key` under `domain` (the `Commitment` digest).
pub fn sign_commitment(c: &Commitment, domain: &B256, key: &SigningKey) -> Signature {
    sign_digest(key, &commitment_digest(c, domain))
}

/// `c` as a commit signed by `buyer_key` and `seller_key` under `domain`.
pub fn signed_commit_under(
    c: &Commitment,
    domain: &B256,
    buyer_key: &SigningKey,
    seller_key: &SigningKey,
) -> KernelOp {
    KernelOp::Commit {
        commitment: c.clone(),
        buyer_sig: sign_commitment(c, domain, buyer_key),
        seller_sig: sign_commitment(c, domain, seller_key),
    }
}

/// `c` as a commit signed by the keys of `buyer_secret` and `seller_secret`
/// under the parity deployment's domain.
pub fn signed_commit(c: &Commitment, buyer_secret: u64, seller_secret: u64) -> KernelOp {
    signed_commit_under(
        c,
        &domain(),
        &make_signing_key(buyer_secret),
        &make_signing_key(seller_secret),
    )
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

/// The resolve of `process_id` at `running_total` over `commitments`, signed
/// by `key` under `domain`.
pub fn signed_resolve(
    process_id: B256,
    running_total: U256,
    commitments: Vec<Commitment>,
    domain: &B256,
    key: &SigningKey,
) -> KernelOp {
    KernelOp::Resolve {
        buyer_sig: sign_resolve(&process_id, &running_total, domain, key),
        process_id,
        running_total,
        commitments,
    }
}

/// An attestation on `target` in `role`, signed by the key of `signer` under
/// its domain (`signer` is the domain and the key): `AttestAsSeller` or
/// `AttestAsBuyer`, over the role's digest (`attest_digest`) of the target's
/// own order hash and process id.
pub fn signed_attestation(
    role: AttesterRole,
    target: &Commitment,
    clause_id: B256,
    stage: u8,
    content_ref: B256,
    proof: AttestationWitness,
    signer: (&B256, &SigningKey),
) -> KernelOp {
    let (domain, key) = signer;
    let (order_hash, process_id) = derive_commitment_ids(domain, target);
    let signature = sign_digest(
        key,
        &attest_digest(
            domain,
            role,
            &process_id,
            &order_hash,
            &clause_id,
            stage,
            &content_ref,
        ),
    );
    let target = target.clone();
    match role {
        AttesterRole::Seller => KernelOp::AttestAsSeller {
            target,
            clause_id,
            stage,
            content_ref,
            seller_sig: signature,
            proof,
        },
        AttesterRole::Buyer => KernelOp::AttestAsBuyer {
            target,
            clause_id,
            stage,
            content_ref,
            buyer_sig: signature,
            proof,
        },
    }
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
/// Written here apart from the relay's own (`ProvenanceProof::opens`,
/// `prover/sequencer/src/fee.rs`) on purpose: a test takes the bytes it
/// expects from this statement, never from the code it tests.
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

// ── Batches ─────────────────────────────────────────────────────────

/// A batch of `operations` under the parity deployment at block time 1000,
/// over `prev_state`.
pub fn batch_on(operations: Vec<KernelOp>, prev_state: KernelStateSnapshot) -> BatchInput {
    BatchInput {
        chain_id: CHAIN_ID,
        verifying_contract: CORE,
        block_timestamp: 1000,
        operations,
        prev_state,
    }
}

/// `batch_on` the empty state.
pub fn batch(operations: Vec<KernelOp>) -> BatchInput {
    batch_on(operations, empty_snapshot())
}
