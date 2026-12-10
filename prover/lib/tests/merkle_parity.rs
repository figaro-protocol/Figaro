//! The guest's leg of the three-way agreement-tree lock.
//!
//! `sdk/tests/merkleParity.test.ts` freezes SDK-built roots, leaves and
//! inclusion proofs into `test/fixtures/merkle-vectors.json`;
//! `test/core/attestation/MerkleParityTest.t.sol` verifies them with the
//! OpenZeppelin library the direct path calls; this file verifies them with
//! the guest's own gate, `kernel::validate_attestation_witness`, which
//! rebuilds the leaf from the clause's `clauseKey` (the `keccak256` of the
//! clause spec without `block`, carried as the key itself) and the clause
//! data hash over the canonical bytes, `keccak256(keccak256(key ‖
//! clauseDataHash))`, and opens it with `merkle::verify_inclusion`. No leaf
//! is rebuilt here: the guest's rebuild must open the SDK's proof, and the
//! SDK's own leaf must open it too.
//!
//! An agreement that instantiates a process design carries the reserved
//! provenance leaf (the vector's optional `provenance` entry): its key is a
//! constant of the agreement format, `keccak256("figaro-agreement-provenance")`,
//! never a clause key, and its bytes are
//! `{"agreementHash":"0x…","processDesignHash":"0x…"}`, which the guest
//! reproduces from the two keys for a first order's usage claim
//! (`kernel::provenance_leaf_bytes`). This file rebuilds that leaf from
//! `leafKey` and the bytes, checks the guest reproduces the SDK's bytes, and
//! opens the frozen proof against `checkoutHash`.
//!
//! `MERKLE_VECTORS` names another file in the same format: the differential
//! fuzz (`scripts/test-cross-impl-fuzz.sh`) points it at the agreements the
//! SDK generated from a seed.
use std::str::FromStr;

use alloy_primitives::{keccak256, B256};

use figaro_kernel::kernel::{
    provenance_leaf_bytes, validate_attestation_witness, PROVENANCE_LEAF_KEY,
};
use figaro_kernel::merkle::verify_inclusion;
use figaro_kernel::types::AttestationWitness;

fn read_fixture(p: &std::path::Path) -> serde_json::Value {
    let text = std::fs::read_to_string(p).unwrap_or_else(|e| panic!("read {}: {e}", p.display()));
    serde_json::from_str(&text).expect("fixture JSON")
}

/// The committed vectors, whatever `MERKLE_VECTORS` names.
fn pinned_fixture() -> serde_json::Value {
    let mut p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    p.pop(); // prover/
    p.pop(); // repo root
    p.push("test/fixtures/merkle-vectors.json");
    read_fixture(&p)
}

/// The file `MERKLE_VECTORS` names, or the committed vectors.
fn fixture() -> serde_json::Value {
    match std::env::var("MERKLE_VECTORS") {
        Ok(p) => read_fixture(std::path::Path::new(&p)),
        Err(_) => pinned_fixture(),
    }
}

fn b256(v: &serde_json::Value) -> B256 {
    B256::from_str(v.as_str().expect("hex string")).expect("bytes32")
}

/// The guest's gate opens the leaf it rebuilds from `key` and
/// `clause_data` against `root` with `proof`, the SDK's own `leaf` opens it
/// too, and the guest refuses the same proof for a key one bit off.
fn the_guest_opens_the_sdk_s_leaf(
    key: B256,
    clause_data: &str,
    leaf: B256,
    proof: &[B256],
    root: B256,
    what: &str,
) {
    let witness = AttestationWitness {
        clause_data_hash: keccak256(clause_data.as_bytes()),
        inclusion_proof: proof.to_vec(),
    };
    if let Err(e) = validate_attestation_witness(&witness, &key, &root) {
        panic!("{what}: the guest's rebuilt leaf does not open the SDK's proof: {e}");
    }
    assert!(
        verify_inclusion(proof, root, leaf),
        "{what}: the SDK's leaf opens the same proof"
    );
    let mut other_key = key;
    other_key.0[31] ^= 1;
    assert!(
        validate_attestation_witness(&witness, &other_key, &root).is_err(),
        "{what}: the guest refuses the proof for another key"
    );
    let mut tampered = leaf;
    tampered.0[31] ^= 1;
    assert!(
        !verify_inclusion(proof, root, tampered),
        "{what}: a tampered leaf does not open"
    );
}

#[test]
fn every_frozen_proof_opens_against_the_rebuilt_leaf() {
    let fx = fixture();
    let agreements = fx["agreements"].as_array().expect("agreements");
    assert_eq!(
        agreements.len() as u64,
        fx["agreementCount"].as_u64().unwrap()
    );
    for agreement in agreements {
        let root = b256(&agreement["checkoutHash"]);
        let clauses = agreement["clauses"].as_array().expect("clauses");
        assert_eq!(
            clauses.len() as u64,
            agreement["clauseCount"].as_u64().unwrap()
        );
        if let Some(provenance) = agreement.get("provenance") {
            opens_the_provenance_leaf(provenance, root);
        }
        for clause in clauses {
            the_guest_opens_the_sdk_s_leaf(
                b256(&clause["clauseKey"]),
                clause["clauseData"].as_str().unwrap(),
                b256(&clause["leaf"]),
                &proof_of(&clause["proof"]),
                root,
                "a clause",
            );
        }
    }
}

/// The reserved provenance leaf: the key is the agreement format's
/// constant, the bytes are what the guest reproduces from the agreementHash
/// and the processDesignHash, and the frozen proof opens against the
/// agreement root.
fn opens_the_provenance_leaf(provenance: &serde_json::Value, root: B256) {
    let key = b256(&provenance["leafKey"]);
    assert_eq!(
        key,
        keccak256(b"figaro-agreement-provenance"),
        "the provenance leaf's key is the agreement format's constant"
    );
    let clause_data = provenance["clauseData"].as_str().unwrap();
    let agreement = b256(&provenance["agreementHash"]);
    let composition = b256(&provenance["processDesignHash"]);
    assert_eq!(
        provenance_leaf_bytes(&agreement, &composition),
        clause_data.as_bytes(),
        "the guest reproduces the SDK's provenance bytes from both keys"
    );
    let mut other = agreement;
    other.0[0] ^= 1;
    assert_ne!(
        provenance_leaf_bytes(&other, &composition),
        clause_data.as_bytes(),
        "a wrong agreementHash reproduces other bytes"
    );
    the_guest_opens_the_sdk_s_leaf(
        key,
        clause_data,
        b256(&provenance["leaf"]),
        &proof_of(&provenance["proof"]),
        root,
        "the provenance leaf",
    );
}

#[test]
fn the_fixture_carries_a_provenance_leaf() {
    let fx = pinned_fixture();
    let carriers = fx["agreements"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|a| a.get("provenance").is_some())
        .count();
    assert!(
        carriers >= 1,
        "the lock covers the reserved provenance leaf"
    );
}

#[test]
fn a_single_clause_root_is_the_leaf() {
    let fx = pinned_fixture();
    let one = &fx["agreements"][1];
    assert_eq!(one["clauseCount"].as_u64().unwrap(), 1);
    assert_eq!(b256(&one["checkoutHash"]), b256(&one["clauses"][0]["leaf"]));
    assert!(one["clauses"][0]["proof"].as_array().unwrap().is_empty());
}

// ── The agreements of a process design, and their provenance leaves ──
//
// `sdk/tests` freezes the agreement hashes, the agreements' clause leaves and
// each agreement's two-key provenance leaf into
// `test/fixtures/process-design-vectors.json`. This leg rebuilds each from the
// bytes with the guest's own functions. The process design's own tree is
// not the guest's: no usage claim opens a proof under a process design hash.

fn process_design_fixture() -> serde_json::Value {
    let mut p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    p.pop(); // prover/
    p.pop(); // repo root
    p.push("test/fixtures/process-design-vectors.json");
    let text = std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("read {}: {e}", p.display()));
    serde_json::from_str(&text).expect("fixture JSON")
}

fn proof_of(v: &serde_json::Value) -> Vec<B256> {
    v.as_array().expect("proof").iter().map(b256).collect()
}

#[test]
fn every_agreement_hash_is_the_root_over_its_clause_leaves() {
    let fx = process_design_fixture();
    let agreements = fx["agreements"].as_array().unwrap();
    let keys: Vec<B256> = agreements
        .iter()
        .map(|a| b256(&a["agreementHash"]))
        .collect();
    for (i, agreement) in agreements.iter().enumerate() {
        let key = keys[i];
        let clauses = agreement["clauses"].as_array().unwrap();
        assert!(
            !clauses.is_empty(),
            "{}: an agreement composes at least one clause",
            agreement["label"]
        );
        for clause in clauses {
            let fills = clause["fillsBytes"].as_str().unwrap();
            assert_eq!(
                keccak256(fills.as_bytes()),
                b256(&clause["fillsHash"]),
                "fillsHash = keccak256(fillsBytes)"
            );
            let leaf = b256(&clause["leaf"]);
            let proof = proof_of(&clause["membershipProof"]);
            the_guest_opens_the_sdk_s_leaf(
                b256(&clause["clauseKey"]),
                fills,
                leaf,
                &proof,
                key,
                "a clause under its agreement hash",
            );
            for (j, other) in keys.iter().enumerate() {
                if j != i {
                    assert!(
                        !verify_inclusion(&proof, *other, leaf),
                        "the clause proof opens under no other agreement's hash"
                    );
                }
            }
        }
        if clauses.len() == 1 {
            assert_eq!(
                key,
                b256(&clauses[0]["leaf"]),
                "a one-clause agreement's hash is its leaf"
            );
        }
    }
}

/// Each agreement of a process design names that design in its provenance
/// bytes, as the guest reproduces them from the two keys. The leaf these
/// bytes make, and its proof, are held through the guest's gate over
/// `merkle-vectors.json` above (`opens_the_provenance_leaf`); this fixture
/// carries no proof of it.
#[test]
fn every_agreement_s_provenance_bytes_are_the_guest_s_reproduction() {
    let fx = process_design_fixture();
    for design in fx["processDesigns"].as_array().unwrap() {
        for entry in design["agreements"].as_array().unwrap() {
            let p = &entry["provenance"];
            assert_eq!(b256(&p["leafKey"]), PROVENANCE_LEAF_KEY);
            assert_eq!(b256(&p["agreementHash"]), b256(&entry["agreementHash"]));
            assert_eq!(
                b256(&p["processDesignHash"]),
                b256(&design["processDesignHash"])
            );
            let bytes =
                provenance_leaf_bytes(&b256(&p["agreementHash"]), &b256(&p["processDesignHash"]));
            assert_eq!(bytes, p["clauseData"].as_str().unwrap().as_bytes());
            assert_eq!(keccak256(&bytes), b256(&p["clauseDataHash"]));
        }
    }
}
