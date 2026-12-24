//! The proof program carries no registration operation. Registering a
//! clause, an agreement, a process design or a member stays on the direct path
//! (`KernelOp`'s doc comment in `src/types.rs`), so what a batch publishes —
//! its operation stream, the only operation data `FigaroBatchVerifier`
//! reads — holds the Core's entries and nothing else: a commit (`0x01`), a
//! resolve (`0x02`), a wallet-code resolve (`0x04`)
//! and a wallet-code attestation (`0x05`), the tags the stream's format
//! documents (`src/operation_stream.rs`).
//!
//! `documented_tag` matches `KernelOp` exhaustively, with no wildcard arm: a
//! new variant stops this file from compiling until it is given its entry,
//! and the test then asserts that the encoder writes that entry and only it.

use figaro_kernel::operation_stream::{decode_operation_stream, encode_operation_stream};
use figaro_kernel::types::*;

mod common;
use common::one_of_each_operation;

/// The stream entry the format documents for each operation; `None` for a
/// signed attestation, which moves no state and is published through the
/// attestation events (public value 5), never the stream.
fn documented_tag(op: &KernelOp) -> Option<u8> {
    match op {
        KernelOp::Commit { .. } => Some(0x01),
        KernelOp::Resolve { .. } => Some(0x02),
        KernelOp::ResolveByWalletCode { .. } => Some(0x04),
        KernelOp::AttestAsSeller { .. } | KernelOp::AttestAsBuyer { .. } => None,
        KernelOp::AttestByWalletCode { .. } => Some(0x05),
    }
}

/// Each operation, encoded alone, is the entry the format documents for it
/// (or none), and decodes back to one entry. The tags a batch
/// can publish are exactly the four documented ones.
#[test]
fn every_operation_publishes_its_documented_entry_and_no_other() {
    let mut tags = std::collections::BTreeSet::new();
    for op in one_of_each_operation() {
        let stream = encode_operation_stream(std::slice::from_ref(&op));
        match documented_tag(&op) {
            None => assert!(stream.is_empty(), "{op:?} publishes no entry"),
            Some(tag) => {
                assert_eq!(stream[0], tag, "{op:?}");
                let (ops, attestations) =
                    decode_operation_stream(&stream).expect("the entry decodes");
                assert_eq!(ops.len() + attestations.len(), 1, "{op:?} is one entry");
                tags.insert(tag);
            }
        }
    }
    assert_eq!(
        tags.into_iter().collect::<Vec<_>>(),
        vec![0x01, 0x02, 0x04, 0x05],
        "a batch publishes the Core's four entries, and no registration"
    );
}
