//! Each refusal of a commit, held by kind: one valid signed commit, changed
//! in exactly one respect, refused with the error `FigaroCore.commit`
//! reverts with (`src/core/kernel/FigaroCore.sol`). The differential fuzz
//! (`fuzz_stream.rs`) reaches these branches too, and asserts no error kind.
//!
//! Each test first runs the unchanged batch and sees it accepted, so the
//! refusal comes from the one respect changed and from nothing else. Every
//! batch runs through both entries of the rules (`common::run_both`): the
//! relay's native run and the proof program's run on the witness refuse with
//! the same error.
use alloy_primitives::{keccak256, Address, B256, U256};

use figaro_kernel::eip712::domain_separator;
use figaro_kernel::kernel::derive_commitment_ids;
use figaro_kernel::types::*;

mod common;
use common::{one_order_process, run_both};
use figaro_test_support::{
    address_of, batch, batch_on, commitment_digest, domain, make_signing_key, root_order, sign,
    signed_commit, signed_resolve, BUYER, BUYER_KEY, CHAIN_ID, CORE, SELLER1, SELLER1_KEY, SELLER2,
    SELLER2_KEY, TOKEN,
};

fn commit(c: &Commitment) -> KernelOp {
    signed_commit(c, BUYER_KEY, SELLER1_KEY)
}

/// A root order of 100 to SELLER1, signed over its own payment.
fn root() -> Commitment {
    root_order(U256::from(100u64), keccak256(b"commit-refusals-root"), 1)
}

fn process_id_of(root: &Commitment) -> B256 {
    derive_commitment_ids(&domain(), root).1
}

/// A sub-order of 50 under `root`'s process, signed over 150.
fn sub(root: &Commitment) -> Commitment {
    Commitment {
        process_id: process_id_of(root),
        buyer: BUYER,
        seller: SELLER1,
        token: TOKEN,
        payment: U256::from(50u64),
        running_total: U256::from(150u64),
        checkout_hash: keccak256(b"commit-refusals-sub"),
        salt: U256::from(2u64),
        commit_deadline: U256::from(2000u64),
    }
}

/// The state holding the one process `pid`, the parity buyer's, at
/// `running_total` with one open order, and the statuses `order_status`.
fn seeded(pid: B256, running_total: U256, order_status: Vec<(B256, u8)>) -> KernelStateSnapshot {
    KernelStateSnapshot {
        processes: vec![(pid, one_order_process(running_total))],
        order_status,
    }
}

/// The unchanged batch applies, and the batch changed in one respect is
/// refused with `want`. Returns nothing: a mismatch panics with both errors.
fn refused_where_the_valid_one_applies(valid: BatchInput, changed: BatchInput, want: KernelError) {
    if let Err(e) = run_both(&valid) {
        panic!("the unchanged batch must apply, it was refused with {e:?}");
    }
    match run_both(&changed) {
        Err(got) => assert_eq!(
            format!("{got:?}"),
            format!("{want:?}"),
            "the refusal's kind"
        ),
        Ok(_) => panic!("expected {want:?}, the changed batch applied"),
    }
}

// ── The stateless gates ───────────────────────────────────────────

/// `FigaroCore.ZeroPayment` (FigaroCore.sol:148): a root order paying zero.
#[test]
fn a_commit_paying_zero_is_refused_zero_payment() {
    let mut changed = root();
    changed.payment = U256::ZERO;
    changed.running_total = U256::ZERO;
    refused_where_the_valid_one_applies(
        batch(vec![commit(&root())]),
        batch(vec![commit(&changed)]),
        KernelError::ZeroPayment,
    );
}

/// `FigaroCore.InvalidBuyerSignature` (FigaroCore.sol:137): the buyer's
/// signature recovers another wallet.
#[test]
fn a_commit_the_buyer_did_not_sign_is_refused_invalid_buyer_signature() {
    refused_where_the_valid_one_applies(
        batch(vec![commit(&root())]),
        batch(vec![signed_commit(&root(), SELLER2_KEY, SELLER1_KEY)]),
        KernelError::InvalidBuyerSignature,
    );
}

/// The two paths sign under one domain name and version and differ in the
/// verifying contract alone. A commit both parties signed under another
/// contract's domain, as an order made for `FigaroCore` is, recovers another
/// signer under the batch's own domain, so the batch path refuses it.
#[test]
fn a_commit_signed_under_another_contracts_domain_is_refused_invalid_buyer_signature() {
    let direct_path_core = Address::repeat_byte(0xC0);
    assert_ne!(direct_path_core, CORE, "the two verifying contracts differ");
    let c = root();
    let digest = commitment_digest(&c, &domain_separator(CHAIN_ID, direct_path_core));
    let signed_for_the_direct_path = KernelOp::Commit {
        commitment: c.clone(),
        buyer_sig: sign(BUYER_KEY, &digest),
        seller_sig: sign(SELLER1_KEY, &digest),
    };
    refused_where_the_valid_one_applies(
        batch(vec![commit(&root())]),
        batch(vec![signed_for_the_direct_path]),
        KernelError::InvalidBuyerSignature,
    );
    // The seller's signature is held to the same domain: with the buyer's
    // made under the batch's domain and the seller's under the other, the
    // seller's is refused.
    let seller_signed_for_the_direct_path = KernelOp::Commit {
        commitment: c.clone(),
        buyer_sig: sign(BUYER_KEY, &commitment_digest(&c, &domain())),
        seller_sig: sign(SELLER1_KEY, &digest),
    };
    refused_where_the_valid_one_applies(
        batch(vec![commit(&root())]),
        batch(vec![seller_signed_for_the_direct_path]),
        KernelError::InvalidSellerSignature,
    );
}

/// The buyer's signature recovers a wallet that sorts below the
/// commitment's buyer: the refusal holds for a wrong signer on either side
/// of the named wallet, as `FigaroCore`'s `!=` does. The commitment names
/// SELLER2's wallet as its buyer and BUYER's key signs for it.
#[test]
fn a_buyer_signature_recovering_a_lower_wallet_is_refused_invalid_buyer_signature() {
    assert!(
        BUYER < SELLER2,
        "the signer's wallet sorts below the named buyer"
    );
    let mut c = root();
    c.buyer = SELLER2;
    refused_where_the_valid_one_applies(
        batch(vec![signed_commit(&c, SELLER2_KEY, SELLER1_KEY)]),
        batch(vec![signed_commit(&c, BUYER_KEY, SELLER1_KEY)]),
        KernelError::InvalidBuyerSignature,
    );
}

/// `FigaroCore.InvalidSellerSignature` (FigaroCore.sol:140): the seller's
/// signature recovers another wallet: SELLER2, which sorts above the named
/// seller, and BUYER, which sorts below it.
#[test]
fn a_commit_the_seller_did_not_sign_is_refused_invalid_seller_signature() {
    let seller = root().seller;
    assert!(SELLER2 > seller);
    assert!(BUYER < seller);
    for wrong in [SELLER2_KEY, BUYER_KEY] {
        refused_where_the_valid_one_applies(
            batch(vec![commit(&root())]),
            batch(vec![signed_commit(&root(), BUYER_KEY, wrong)]),
            KernelError::InvalidSellerSignature,
        );
    }
}

// ── A root order ──────────────────────────────────────────────────

/// `FigaroCore.ProcessAlreadyExists` (FigaroCore.sol:151): the same root
/// order committed twice names the same process twice.
#[test]
fn a_root_order_committed_twice_is_refused_process_already_exists() {
    refused_where_the_valid_one_applies(
        batch(vec![commit(&root())]),
        batch(vec![commit(&root()), commit(&root())]),
        KernelError::ProcessAlreadyExists,
    );
}

/// `FigaroCore.InvalidRootRunningTotal` (FigaroCore.sol:154): a root order
/// signed for a running total that is not its own payment, above it or
/// below it.
#[test]
fn a_root_order_whose_running_total_is_not_its_payment_is_refused() {
    for running_total in [101u64, 99] {
        let mut changed = root();
        changed.running_total = U256::from(running_total);
        refused_where_the_valid_one_applies(
            batch(vec![commit(&root())]),
            batch(vec![commit(&changed)]),
            KernelError::InvalidRootRunningTotal,
        );
    }
}

// ── A sub-order ───────────────────────────────────────────────────

/// `FigaroCore.UnknownProcess` on a commit (FigaroCore.sol:163): a sub-order
/// of a process no commit created.
#[test]
fn a_sub_order_of_a_process_never_committed_is_refused_unknown_process() {
    let r = root();
    let mut changed = sub(&r);
    changed.process_id = keccak256(b"a process no commit created");
    refused_where_the_valid_one_applies(
        batch(vec![commit(&r), commit(&sub(&r))]),
        batch(vec![commit(&r), commit(&changed)]),
        KernelError::UnknownProcess,
    );
}

/// `FigaroCore.ProcessAlreadyResolved` (FigaroCore.sol:164): a sub-order
/// after the buyer resolved the process.
#[test]
fn a_sub_order_of_a_resolved_process_is_refused_process_already_resolved() {
    let r = root();
    let resolve = signed_resolve(
        process_id_of(&r),
        r.running_total,
        vec![r.clone()],
        &domain(),
        &make_signing_key(BUYER_KEY),
    );
    refused_where_the_valid_one_applies(
        batch(vec![commit(&r), commit(&sub(&r))]),
        batch(vec![commit(&r), resolve, commit(&sub(&r))]),
        KernelError::ProcessAlreadyResolved,
    );
}

/// `FigaroCore.NotProcessBuyer` on a commit (FigaroCore.sol:165): a sub-order
/// that another wallet signs as its buyer, with both signatures valid.
#[test]
fn a_sub_order_whose_buyer_is_not_the_root_buyer_is_refused_not_process_buyer() {
    const OTHER_BUYER_KEY: u64 = 0xB0C;
    let r = root();
    let mut changed = sub(&r);
    changed.buyer = address_of(OTHER_BUYER_KEY);
    refused_where_the_valid_one_applies(
        batch(vec![commit(&r), commit(&sub(&r))]),
        batch(vec![
            commit(&r),
            signed_commit(&changed, OTHER_BUYER_KEY, SELLER1_KEY),
        ]),
        KernelError::NotProcessBuyer,
    );
}

/// The same refusal where the sub-order's buyer sorts below the root buyer:
/// the root order names SELLER2's wallet as its buyer and SELLER2 signs it,
/// and the sub-order is signed by BUYER as its own buyer.
#[test]
fn a_sub_order_whose_buyer_sorts_below_the_root_buyer_is_refused_not_process_buyer() {
    assert!(BUYER < SELLER2, "the sub-order's buyer sorts below");
    let mut r = root();
    r.buyer = SELLER2;
    let mut valid_sub = sub(&r);
    valid_sub.buyer = SELLER2;
    let changed = sub(&r);
    refused_where_the_valid_one_applies(
        batch(vec![
            signed_commit(&r, SELLER2_KEY, SELLER1_KEY),
            signed_commit(&valid_sub, SELLER2_KEY, SELLER1_KEY),
        ]),
        batch(vec![
            signed_commit(&r, SELLER2_KEY, SELLER1_KEY),
            signed_commit(&changed, BUYER_KEY, SELLER1_KEY),
        ]),
        KernelError::NotProcessBuyer,
    );
}

/// `FigaroCore.TokenMismatch` (FigaroCore.sol:166): a sub-order in another
/// token than its process's, one whose address sorts above the process's
/// token and one below it.
#[test]
fn a_sub_order_in_another_token_is_refused_token_mismatch() {
    let (above, below) = (Address::repeat_byte(0x77), Address::repeat_byte(0x11));
    assert!(below < TOKEN && TOKEN < above);
    for token in [above, below] {
        let r = root();
        let mut changed = sub(&r);
        changed.token = token;
        refused_where_the_valid_one_applies(
            batch(vec![commit(&r), commit(&sub(&r))]),
            batch(vec![commit(&r), commit(&changed)]),
            KernelError::TokenMismatch,
        );
    }
}

/// `FigaroCore.RunningTotalMismatch(expected, actual)` (FigaroCore.sol:170):
/// a sub-order signed for 151, or for 149, where the process reaches
/// 100 + 50 = 150.
#[test]
fn a_sub_order_signed_for_another_running_total_is_refused_running_total_mismatch() {
    for signed in [151u64, 149] {
        let r = root();
        let mut changed = sub(&r);
        changed.running_total = U256::from(signed);
        refused_where_the_valid_one_applies(
            batch(vec![commit(&r), commit(&sub(&r))]),
            batch(vec![commit(&r), commit(&changed)]),
            KernelError::RunningTotalMismatch {
                expected: U256::from(signed),
                actual: U256::from(150u64),
            },
        );
    }
}

/// The running total's sum past 2^256 - 1: `FigaroCore` adds with Solidity's
/// checked arithmetic (FigaroCore.sol:168), which reverts there, and the
/// mirror refuses it as `Overflow`, never by wrapping to a small total.
///
/// No sequence of commits reaches such a process: a seller's bond is twice
/// the running total, so a total above half the range is refused at the
/// bond. The previous state is therefore seeded with a process at the top of
/// the range, which only this branch reads. A sub-order signed for the
/// wrapped total (0) would be accepted by a mirror that wraps, so the test
/// signs for exactly that value.
#[test]
fn a_sub_order_whose_running_total_passes_the_range_is_refused_overflow() {
    let pid = keccak256(b"a process at the top of the range");
    let order = |payment: u64, running_total: U256| Commitment {
        process_id: pid,
        buyer: BUYER,
        seller: SELLER1,
        token: TOKEN,
        payment: U256::from(payment),
        running_total,
        checkout_hash: keccak256(b"commit-refusals-overflow"),
        salt: U256::from(3u64),
        commit_deadline: U256::from(2000u64),
    };
    // The unchanged sub-order: 100 on a process at 100 reaches 200.
    let valid = batch_on(
        vec![commit(&order(100, U256::from(200u64)))],
        seeded(pid, U256::from(100u64), vec![]),
    );
    // Changed in one respect: the process stands at 2^256 - 100, so adding
    // 100 passes the range by one; the order signs for the wrapped sum, 0.
    let top = U256::MAX - U256::from(99u64);
    let changed = batch_on(
        vec![commit(&order(100, U256::ZERO))],
        seeded(pid, top, vec![]),
    );
    refused_where_the_valid_one_applies(valid, changed, KernelError::Overflow);
}

/// `FigaroCore.DuplicateCommitment` (the order's nullifier): a sub-order
/// whose order hash the state already holds as committed.
///
/// No sequence of commits reaches it: the same sub-order signed again names
/// a running total the process has since passed, so `RunningTotalMismatch`
/// refuses it first, and the same root order is `ProcessAlreadyExists`
/// (K-9 says the same of the Core). The previous state is therefore seeded:
/// a process at 100 with one open order and, in the changed batch only, the
/// sub-order's own hash already at status 1. Every other check passes, so
/// only the nullifier can refuse it.
#[test]
fn a_sub_order_whose_hash_is_already_committed_is_refused_duplicate_commitment() {
    let r = root();
    let pid = process_id_of(&r);
    let s = sub(&r);
    let (order_hash, derived_pid) = derive_commitment_ids(&domain(), &s);
    assert_eq!(derived_pid, pid, "the sub-order names the root's process");
    let at_100 = |order_status| seeded(pid, U256::from(100u64), order_status);
    refused_where_the_valid_one_applies(
        batch_on(vec![commit(&s)], at_100(vec![])),
        batch_on(vec![commit(&s)], at_100(vec![(order_hash, 1)])),
        KernelError::DuplicateCommitment,
    );
}
