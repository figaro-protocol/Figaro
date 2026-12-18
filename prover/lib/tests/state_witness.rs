//! The working state's witness discipline (`figaro_kernel::state::KernelState`):
//! the guest holds only the entries its batch's witness carries, and every
//! access, a read or a write, refuses any other key as `UnwitnessedKey`. The
//! relay learns which entries a witness must carry from the keys every access
//! notes (`touched`), writes included.
//!
//! The rules read an entry before they write it, so a batch alone never
//! reaches a write of an unread key. These tests call the two writes
//! directly, so the refusal and the note are held on the writes themselves.
use alloy_primitives::{keccak256, U256};

use figaro_kernel::state::{KernelState, ORDER_TAG, PROCESS_TAG};
use figaro_kernel::types::*;

mod common;
use figaro_test_support::{BUYER, TOKEN};

fn a_process() -> ProcessState {
    ProcessState {
        root_buyer: BUYER,
        token: TOKEN,
        running_total: U256::from(100u64),
        active_order_count: 1,
    }
}

fn empty_witness() -> StateWitness {
    StateWitness {
        processes: vec![],
        orders: vec![],
        proof: vec![],
    }
}

/// A guest state built from a witness that carries neither key refuses an
/// insert of a process and a write of an order's status.
#[test]
fn a_write_of_a_key_the_witness_does_not_carry_is_refused() {
    let id = keccak256(b"a process the witness leaves out");
    let order = keccak256(b"an order the witness leaves out");
    let mut state = KernelState::from_witness(&empty_witness()).expect("an empty witness");

    match state.insert_process(id, a_process()) {
        Err(KernelError::UnwitnessedKey) => {}
        other => panic!("insert_process: expected UnwitnessedKey, got {other:?}"),
    }
    match state.set_order_status(order, 1) {
        Err(KernelError::UnwitnessedKey) => {}
        other => panic!("set_order_status: expected UnwitnessedKey, got {other:?}"),
    }
}

/// The same writes on a witness that carries both keys, as absent, apply.
#[test]
fn a_write_of_a_key_the_witness_carries_applies() {
    let id = keccak256(b"a process the witness carries");
    let order = keccak256(b"an order the witness carries");
    let witness = StateWitness {
        processes: vec![(id, None)],
        orders: vec![(order, None)],
        proof: vec![],
    };
    let mut state = KernelState::from_witness(&witness).expect("the witness");
    state
        .insert_process(id, a_process())
        .expect("insert_process");
    state.set_order_status(order, 1).expect("set_order_status");
    assert_eq!(
        state
            .order_status_of(&order)
            .expect("the order is witnessed"),
        1
    );
}

/// On the relay's full state a write alone notes its key, so the witness
/// the relay builds for a batch carries every entry the batch wrote.
#[test]
fn a_write_notes_its_key_as_touched() {
    let id = keccak256(b"a process written and never read");
    let order = keccak256(b"an order written and never read");
    let mut state = KernelState::new();
    state
        .insert_process(id, a_process())
        .expect("insert_process");
    state.set_order_status(order, 1).expect("set_order_status");
    let touched = state.touched();
    assert!(
        touched.contains(&(PROCESS_TAG, id)),
        "the inserted process is touched"
    );
    assert!(
        touched.contains(&(ORDER_TAG, order)),
        "the written order is touched"
    );
    assert_eq!(touched.len(), 2, "no other key is touched");
}
