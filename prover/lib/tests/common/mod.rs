//! The rules crate's tests' one support module: the fixture's field readers,
//! the seeded values, the batch builders, and the one helper that
//! runs a batch through BOTH entries of the rules — the relay's native run
//! (`apply_batch_with_state`) and the proof program's (`apply_guest` on the
//! witness the relay builds, `guest_input`) — and holds them to the same
//! answer.
//!
//! The parity keys, their deployment and the signing helpers are
//! `figaro_test_support`'s, which the prove-test harness and the relay's tests
//! share. Each test file includes this module with `mod common;`; a file uses
//! only part of it, so unused items are allowed here.
#![allow(dead_code)]

use std::str::FromStr;

use alloy_primitives::{keccak256, Address, Bytes, B256, U256};

use figaro_kernel::kernel::{apply_batch_with_state, apply_guest, apply_operations, guest_input};
use figaro_kernel::state::KernelState;
use figaro_kernel::types::*;
use figaro_test_support::{empty_snapshot, repo_root, BUYER, CHAIN_ID, CORE, SELLER1, TOKEN};

// ── Fixtures ─────────────────────────────────────────────────────────

#[allow(unused_imports)]
pub use figaro_test_support::{fixture, read_json};

/// The environment variable that makes a fixture-writing test write its
/// fixture before it compares: `FIGARO_WRITE_FIXTURES=1 cargo test -p
/// figaro-kernel --test <file>`.
pub const WRITE_FIXTURES: &str = "FIGARO_WRITE_FIXTURES";

/// Hold the committed fixture `name` (under `test/fixtures/`) to `produced`,
/// what this build's encoder writes: a drift between the two fails. With
/// `FIGARO_WRITE_FIXTURES=1` the fixture is first rewritten from `produced`,
/// so the same test is the generator; the comparison then still runs. Under
/// CI (`CI` set) the variable fails the test: a run that wrote the fixture
/// would compare the encoder with itself, and the independent check of the
/// committed bytes is the Solidity side's.
pub fn committed_fixture_is(name: &str, produced: &serde_json::Value) {
    let path = repo_root().join("test/fixtures").join(name);
    if std::env::var(WRITE_FIXTURES).as_deref() == Ok("1") {
        assert!(
            std::env::var_os("CI").is_none(),
            "{WRITE_FIXTURES}=1 under CI would compare {name} with the encoder that wrote it"
        );
        std::fs::write(
            &path,
            serde_json::to_string_pretty(produced).unwrap() + "\n",
        )
        .unwrap_or_else(|e| panic!("write {}: {e}", path.display()));
    }
    let committed = fixture(name);
    assert_eq!(
        &committed, produced,
        "{name} drifted from the encoder: rewrite it with {WRITE_FIXTURES}=1"
    );
}

pub fn s(v: &serde_json::Value) -> &str {
    v.as_str().expect("string field")
}
pub fn b256(v: &serde_json::Value) -> B256 {
    B256::from_str(s(v)).expect("bytes32")
}
pub fn addr(v: &serde_json::Value) -> Address {
    Address::from_str(s(v)).expect("address")
}
/// A uint the fixtures write as a decimal string (a uint256 does not fit
/// JSON's number).
pub fn u256(v: &serde_json::Value) -> U256 {
    U256::from_str_radix(s(v), 10).expect("decimal uint")
}
pub fn count(v: &serde_json::Value) -> usize {
    s(v).parse().expect("count")
}
pub fn words(v: &serde_json::Value) -> Vec<B256> {
    v.as_array().expect("array").iter().map(b256).collect()
}
pub fn hex_bytes(v: &serde_json::Value) -> Vec<u8> {
    alloy_primitives::hex::decode(s(v)).expect("hex")
}
/// A 65-byte `r ‖ s ‖ v` signature as the Foundry half writes it.
pub fn signature(v: &serde_json::Value) -> Signature {
    let bytes = hex_bytes(v);
    assert_eq!(bytes.len(), 65, "a stream signature is 65 bytes");
    Signature {
        r: B256::from_slice(&bytes[..32]),
        s: B256::from_slice(&bytes[32..64]),
        v: bytes[64],
    }
}

/// An attestation's witness as a fixture object writes it: the committed
/// clauseData's hash and the inclusion proof.
pub fn attestation_witness(o: &serde_json::Value) -> AttestationWitness {
    AttestationWitness {
        clause_data_hash: b256(&o["clauseDataHash"]),
        inclusion_proof: words(&o["inclusionProof"]),
    }
}

/// A commitment as a fixture object writes it, its own process id under
/// `process_id_key` (the Foundry streams write `commitmentProcessId`, beside
/// the derived `processId`; the SDK's vectors write `processId`).
pub fn commitment_json(o: &serde_json::Value, process_id_key: &str) -> Commitment {
    Commitment {
        process_id: b256(&o[process_id_key]),
        buyer: addr(&o["buyer"]),
        seller: addr(&o["seller"]),
        token: addr(&o["token"]),
        payment: u256(&o["payment"]),
        running_total: u256(&o["runningTotal"]),
        checkout_hash: b256(&o["checkoutHash"]),
        salt: u256(&o["salt"]),
        commit_deadline: u256(&o["commitDeadline"]),
    }
}

/// A commitment as the Foundry streams write it: its own process id under
/// `commitmentProcessId`.
pub fn stream_commitment(o: &serde_json::Value) -> Commitment {
    commitment_json(o, "commitmentProcessId")
}

/// The `Attestation` event as the EVM logs it: the signature and the three
/// indexed words as topics, the three unindexed words as data. Written here
/// from the coordinator's event declaration, independently of the rules crate.
pub fn encode_log(e: &AttestationEventData) -> (Vec<B256>, Vec<u8>) {
    let signature = keccak256(b"Attestation(bytes32,bytes32,address,bytes32,uint8,bytes32)");
    let mut attester = [0u8; 32];
    attester[12..].copy_from_slice(e.attester.as_slice());
    let mut data = Vec::with_capacity(96);
    data.extend_from_slice(e.clause_id.as_slice());
    let mut stage = [0u8; 32];
    stage[31] = e.stage;
    data.extend_from_slice(&stage);
    data.extend_from_slice(e.content_ref.as_slice());
    (
        vec![signature, e.order_hash, e.process_id, B256::from(attester)],
        data,
    )
}

// ── Values ──────────────────────────────────────────────────────────

/// `n` tokens of 18 decimals, in the token's smallest unit.
pub fn ether(n: u64) -> U256 {
    U256::from(n) * U256::from(1_000_000_000_000_000_000u64)
}

/// A signature of bytes that recovers nobody, told apart by `byte`.
pub fn sig(byte: u8) -> Signature {
    Signature {
        v: 27,
        r: B256::repeat_byte(byte),
        s: B256::repeat_byte(byte.wrapping_add(1)),
    }
}

/// A commitment between the parity buyer and its first seller, every other
/// field told apart by `seed`.
pub fn commitment(seed: u8) -> Commitment {
    Commitment {
        process_id: B256::repeat_byte(seed),
        buyer: BUYER,
        seller: SELLER1,
        token: TOKEN,
        payment: U256::from(100u64) + U256::from(seed),
        running_total: U256::from(200u64) + U256::from(seed),
        checkout_hash: keccak256([seed]),
        salt: U256::from(seed) << 200,
        commit_deadline: U256::from(1000u64),
    }
}

/// A process of the parity buyer in the parity token, at `running_total`
/// with one open order.
pub fn one_order_process(running_total: U256) -> ProcessState {
    ProcessState {
        root_buyer: BUYER,
        token: TOKEN,
        running_total,
        active_order_count: 1,
    }
}

/// An attestation's witness with a proof of two siblings, told apart by `seed`.
pub fn witness(seed: u8) -> AttestationWitness {
    AttestationWitness {
        clause_data_hash: B256::repeat_byte(seed),
        inclusion_proof: vec![B256::repeat_byte(0xcc), B256::repeat_byte(0xdd)],
    }
}

/// One operation of each `KernelOp` variant, the wallet-code attestation in
/// both roles. No wildcard arm: a variant added to the guest's operations
/// fails to compile here until it is given a value.
pub fn one_of_each_operation() -> Vec<KernelOp> {
    let ops = vec![
        KernelOp::Commit {
            commitment: commitment(1),
            buyer_sig: sig(0x10),
            seller_sig: sig(0x20),
        },
        KernelOp::Resolve {
            process_id: B256::repeat_byte(2),
            running_total: U256::MAX,
            commitments: vec![commitment(2), commitment(3)],
            buyer_sig: sig(0x30),
        },
        KernelOp::ResolveByWalletCode {
            process_id: B256::repeat_byte(4),
            running_total: U256::from(7u64),
            commitments: vec![commitment(4)],
            authorization: Bytes::from(vec![0xab; 70]),
        },
        KernelOp::AttestAsSeller {
            target: commitment(5),
            clause_id: B256::repeat_byte(0x51),
            stage: 1,
            content_ref: B256::repeat_byte(0x52),
            seller_sig: sig(0x50),
            proof: witness(0x53),
        },
        KernelOp::AttestAsBuyer {
            target: commitment(6),
            clause_id: B256::repeat_byte(0x61),
            stage: 0,
            content_ref: B256::repeat_byte(0x62),
            buyer_sig: sig(0x60),
            proof: witness(0x63),
        },
        KernelOp::AttestByWalletCode {
            role: AttesterRole::Buyer,
            target: commitment(7),
            clause_id: B256::repeat_byte(0x71),
            stage: 2,
            content_ref: B256::repeat_byte(0x72),
            authorization: Bytes::new(),
            proof: witness(0x73),
        },
        KernelOp::AttestByWalletCode {
            role: AttesterRole::Seller,
            target: commitment(8),
            clause_id: B256::repeat_byte(0x81),
            stage: 3,
            content_ref: B256::repeat_byte(0x82),
            authorization: Bytes::from(vec![0x01, 0x02, 0x03]),
            proof: AttestationWitness {
                clause_data_hash: B256::repeat_byte(0x83),
                inclusion_proof: vec![],
            },
        },
    ];
    for op in &ops {
        match op {
            KernelOp::Commit { .. }
            | KernelOp::Resolve { .. }
            | KernelOp::ResolveByWalletCode { .. }
            | KernelOp::AttestAsSeller { .. }
            | KernelOp::AttestAsBuyer { .. }
            | KernelOp::AttestByWalletCode { .. } => {}
        }
    }
    ops
}

// ── Batches ─────────────────────────────────────────────────────────

/// A batch of `operations` under the parity deployment at block time 1000,
/// over `prev_state`, claiming no use.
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

// ── Both entries of the rules ───────────────────────────────────────

/// What a native run returns: the public values, the positions, the events
/// and the post-state.
pub type Run = (PublicValues, Vec<NetPosition>, BatchEvents, KernelState);

/// Run `input` through the relay's native entry and through the proof
/// program's, and hold them to one answer; return the native run's.
///
/// - Accepted natively: the relay's witness builder (`guest_input`, the
///   function `prove_batch` calls) must build the guest's input, and
///   `apply_guest` on it must return the same public values (byte for byte,
///   as the guest commits them), the same positions and the same events.
/// - Refused natively: `guest_input` refuses with the same error; and the
///   guest, handed the witness of exactly the entries the native run read
///   before it refused, refuses with the same error too, so a batch the
///   relay refuses is one no prover can prove.
pub fn run_both_with_state(input: &BatchInput) -> Result<Run, KernelError> {
    let native = apply_batch_with_state(input);
    match &native {
        Ok((pv, positions, events, _)) => {
            let guest = guest_input(input).unwrap_or_else(|e| {
                panic!("the native run accepted the batch, the witness builder refused it: {e:?}")
            });
            let (gpv, gpositions, gevents) = apply_guest(&guest).unwrap_or_else(|e| {
                panic!("the native run accepted the batch, the guest refused it: {e:?}")
            });
            assert_eq!(
                gpv.abi_encode(),
                pv.abi_encode(),
                "the guest commits the native run's public values"
            );
            assert_eq!(
                format!("{gpositions:?}"),
                format!("{positions:?}"),
                "the guest's positions are the native run's"
            );
            assert_eq!(
                format!("{gevents:?}"),
                format!("{events:?}"),
                "the guest's events are the native run's"
            );
        }
        Err(e) => {
            let want = format!("{e:?}");
            match guest_input(input) {
                Ok(_) => panic!("the native run refused with {want}, the witness builder accepted"),
                Err(ge) => assert_eq!(format!("{ge:?}"), want, "the witness builder's refusal"),
            }
            let guest = witness_up_to_the_refusal(input);
            match apply_guest(&guest) {
                Ok(_) => panic!("the native run refused with {want}, the guest ACCEPTED"),
                Err(ge) => assert_eq!(format!("{ge:?}"), want, "the guest's refusal"),
            }
        }
    }
    native
}

/// `run_both_with_state` without the post-state.
pub fn run_both(
    input: &BatchInput,
) -> Result<(PublicValues, Vec<NetPosition>, BatchEvents), KernelError> {
    run_both_with_state(input).map(|(pv, positions, events, _)| (pv, positions, events))
}

/// The guest's input for a batch the native run refuses: `guest_input`
/// refuses such a batch and builds no witness, so this one carries the
/// witness of every entry the native rules read before the refusal (the
/// public `apply_operations`, which `execute` runs), against the previous state.
fn witness_up_to_the_refusal(input: &BatchInput) -> GuestInput {
    let prev = KernelState::from_snapshot(&input.prev_state);
    let mut state = prev.clone();
    let _ = apply_operations(
        &mut state,
        input.chain_id,
        input.verifying_contract,
        input.block_timestamp,
        &input.operations,
    );
    GuestInput {
        chain_id: input.chain_id,
        verifying_contract: input.verifying_contract,
        block_timestamp: input.block_timestamp,
        operations: input.operations.clone(),
        prev_witness: prev.witness_for(&state.touched()),
    }
}
