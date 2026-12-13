/// The order list a batched resolve carries, held to `FigaroCore.resolveProcess`:
/// a list names every open order of its process once, or the batch is refused.
///
/// `FigaroCore` checks the list's length against the process's open-order count,
/// then, for each listed order in turn, that its status is committed (1), pays it
/// and sets its status to resolved (2) inside the loop: an order listed twice is
/// read the second time as not committed. `apply_resolve` (`src/kernel.rs`) does
/// the same. These tests hold each refusal: a repeated order at the true length
/// and longer, a dropped order, an order of another process, a wallet-code
/// resolve listing another buyer's orders, an empty list, a
/// resolve signed by a wallet that is not the root buyer, a resolve of a
/// process already resolved, and a resolve of a process never committed. The
/// sequence of a correct list is free on both paths.
///
/// Every batch runs through both entries of the rules (`common::run_both`).
use alloy_primitives::{keccak256, Address, B256, U256};

use figaro_kernel::eip712::*;
use figaro_kernel::kernel::order_hash_in;
use figaro_kernel::types::*;

mod common;
use common::{
    empty_snapshot, key_address, make_signing_key, run_both, sign_digest, BUYER, BUYER_KEY,
    CHAIN_ID, CORE, SELLER1_KEY, SELLER2_KEY, SELLER3_KEY, TOKEN,
};

fn address_of(secret: u64) -> Address {
    key_address(&make_signing_key(secret))
}

fn sign(secret: u64, digest: &B256) -> Signature {
    sign_digest(&make_signing_key(secret), digest)
}

fn domain() -> B256 {
    domain_separator(CHAIN_ID, CORE)
}

fn ether(n: u64) -> U256 {
    U256::from(n) * U256::from(1_000_000_000_000_000_000u64)
}

fn commit_op(c: &Commitment, buyer_key: u64, seller_key: u64) -> KernelOp {
    let digest = typed_data_hash(&domain(), &commitment_struct_hash(c));
    KernelOp::Commit {
        commitment: c.clone(),
        buyer_sig: sign(buyer_key, &digest),
        seller_sig: sign(seller_key, &digest),
    }
}

fn resolve_op(process_id: B256, value: U256, list: Vec<Commitment>, signer: u64) -> KernelOp {
    let digest = typed_data_hash(&domain(), &resolve_struct_hash(&process_id, &value));
    KernelOp::Resolve {
        process_id,
        running_total: value,
        commitments: list,
        buyer_sig: sign(signer, &digest),
    }
}

fn order_hash(process_id: &B256, c: &Commitment) -> B256 {
    order_hash_in(process_id, c)
}

/// One process of `n` orders (n is 2 or 3): a root of 100 ether to the first
/// seller, then 50 ether to the second and 30 ether to the third, each signed
/// over the running total. Returns the process id, the orders in the sequence
/// they were committed, and the commit operations with their seller keys.
struct Process {
    id: B256,
    orders: Vec<Commitment>,
    commits: Vec<KernelOp>,
}

fn process(n: usize, salt: u64) -> Process {
    process_of(BUYER_KEY, n, salt)
}

/// The same process, committed by the buyer whose key is `buyer_key`.
fn process_of(buyer_key: u64, n: usize, salt: u64) -> Process {
    let buyer = address_of(buyer_key);
    let sellers = [SELLER1_KEY, SELLER2_KEY, SELLER3_KEY];
    let payments = [100u64, 50, 30];
    let root = Commitment {
        process_id: B256::ZERO,
        buyer,
        seller: address_of(SELLER1_KEY),
        token: TOKEN,
        payment: ether(100),
        running_total: ether(100),
        checkout_hash: keccak256(format!("resolve-lists-root-{salt}")),
        salt: U256::from(salt),
        commit_deadline: U256::from(2000u64),
    };
    let id = typed_data_hash(&domain(), &commitment_struct_hash(&root));
    let mut orders = vec![root];
    let mut total = 100u64;
    for i in 1..n {
        total += payments[i];
        orders.push(Commitment {
            process_id: id,
            buyer,
            seller: address_of(sellers[i]),
            token: TOKEN,
            payment: ether(payments[i]),
            running_total: ether(total),
            checkout_hash: keccak256(format!("resolve-lists-sub-{salt}-{i}")),
            salt: U256::from(salt * 100 + i as u64),
            commit_deadline: U256::from(2000u64),
        });
    }
    let commits = orders
        .iter()
        .enumerate()
        .map(|(i, c)| commit_op(c, buyer_key, sellers[i]))
        .collect();
    Process {
        id,
        orders,
        commits,
    }
}

impl Process {
    fn value(&self) -> U256 {
        self.orders.last().unwrap().running_total
    }
    fn pick(&self, at: &[usize]) -> Vec<Commitment> {
        at.iter().map(|&i| self.orders[i].clone()).collect()
    }
}

fn batch(operations: Vec<KernelOp>) -> BatchInput {
    BatchInput {
        chain_id: CHAIN_ID,
        verifying_contract: CORE,
        block_timestamp: 1000,
        operations,
        prev_state: empty_snapshot(),
        usage_claims: vec![],
        usage_period: 0,
    }
}

/// The process's commits, then a resolve by the buyer over `list`.
fn resolve_list(p: &Process, list: Vec<Commitment>) -> Result<Vec<NetPosition>, KernelError> {
    let mut ops = p.commits.clone();
    ops.push(resolve_op(p.id, p.value(), list, BUYER_KEY));
    run_both(&batch(ops)).map(|(_, positions, _)| positions)
}

fn expect_not_committed(p: &Process, at: &[usize], repeated: usize) {
    match resolve_list(p, p.pick(at)) {
        Err(KernelError::OrderNotCommitted(h)) => {
            assert_eq!(
                h,
                order_hash(&p.id, &p.orders[repeated]),
                "list {at:?}: the repeated order"
            )
        }
        other => panic!("list {at:?}: expected OrderNotCommitted, got {other:?}"),
    }
}

fn expect_incomplete(p: &Process, list: Vec<Commitment>, what: &str) {
    let provided = list.len() as u64;
    match resolve_list(p, list) {
        Err(KernelError::IncompleteOrderList {
            required,
            provided: given,
        }) => {
            assert_eq!(required, p.orders.len() as u64, "{what}: required");
            assert_eq!(given, provided, "{what}: provided");
        }
        other => panic!("{what}: expected IncompleteOrderList, got {other:?}"),
    }
}

// ── An order listed twice ─────────────────────────────────────────

#[test]
fn a_resolve_list_repeating_an_order_of_a_two_order_process_is_refused() {
    let p = process(2, 1);
    // At the true length: the loop pays the first listing and refuses the second.
    expect_not_committed(&p, &[0, 0], 0);
    expect_not_committed(&p, &[1, 1], 1);
    // Longer than the open orders: the length check refuses it first.
    expect_incomplete(&p, p.pick(&[0, 1, 0]), "first repeated, longer");
    expect_incomplete(&p, p.pick(&[0, 1, 1]), "last repeated, longer");
    // The true list resolves.
    assert!(
        resolve_list(&p, p.pick(&[0, 1])).is_ok(),
        "the true list resolves"
    );
}

#[test]
fn a_resolve_list_repeating_an_order_of_a_three_order_process_is_refused() {
    let p = process(3, 2);
    expect_not_committed(&p, &[0, 0, 2], 0); // the first, in place of the middle
    expect_not_committed(&p, &[0, 1, 1], 1); // the middle, in place of the last
    expect_not_committed(&p, &[2, 1, 2], 2); // the last, in place of the first
    expect_incomplete(&p, p.pick(&[0, 1, 2, 0]), "first repeated, longer");
    expect_incomplete(&p, p.pick(&[0, 1, 2, 1]), "middle repeated, longer");
    expect_incomplete(&p, p.pick(&[0, 1, 2, 2]), "last repeated, longer");
    assert!(
        resolve_list(&p, p.pick(&[0, 1, 2])).is_ok(),
        "the true list resolves"
    );
}

// ── A list that does not name every open order ────────────────────

#[test]
fn a_resolve_list_missing_an_order_or_empty_is_refused() {
    let p = process(3, 3);
    expect_incomplete(&p, p.pick(&[1, 2]), "first dropped");
    expect_incomplete(&p, p.pick(&[0, 2]), "middle dropped");
    expect_incomplete(&p, p.pick(&[0, 1]), "last dropped");
    expect_incomplete(&p, vec![], "empty");
}

#[test]
fn a_resolve_list_naming_an_order_of_another_process_is_refused() {
    let p = process(3, 4);
    let other = process(2, 5);
    for (place, foreign) in [(0usize, 0usize), (1, 1), (2, 0)] {
        let mut list = p.orders.clone();
        list[place] = other.orders[foreign].clone();
        let mut ops = p.commits.clone();
        ops.extend(other.commits.clone());
        ops.push(resolve_op(p.id, p.value(), list, BUYER_KEY));
        match run_both(&batch(ops)) {
            // The order hash binds the process: the other process's order,
            // hashed under this one, names no committed order.
            Err(KernelError::OrderNotCommitted(h)) => {
                assert_eq!(
                    h,
                    order_hash(&p.id, &other.orders[foreign]),
                    "place {place}"
                )
            }
            other => panic!("place {place}: expected OrderNotCommitted, got {other:?}"),
        }
    }
}

/// The code fixes no sequence: each listed order is checked and paid on its
/// own, and the authorization signs the process and its value, not the list.
/// A correct set in another sequence resolves with the same positions.
/// The wallet-code form carries no signature the guest recovers: the
/// verifier asks the code of the buyer it reads from the listed orders
/// (`FigaroBatchVerifier._resolveByWalletCode`). So the guest must refuse a
/// list whose orders another buyer committed, or the verifier would ask that
/// buyer's code to resolve this process. Such an order, hashed under this
/// process, names no committed order: the refusal is `OrderNotCommitted`.
/// The guest has no `NotProcessBuyer` for this form; the root buyer's code
/// refusing bytes it did not give is the verifier's
/// `WalletCodeAuthorizationRefused`, tested in Foundry.
#[test]
fn a_wallet_code_resolve_listing_another_buyer_s_orders_is_refused() {
    let p = process(2, 11);
    let other = process_of(SELLER3_KEY, 2, 12);
    assert_ne!(other.orders[0].buyer, BUYER, "the other process's buyer");
    assert_eq!(
        other.value(),
        p.value(),
        "the listed payments sum to the value"
    );
    let wallet_code_resolve = |list: Vec<Commitment>| KernelOp::ResolveByWalletCode {
        process_id: p.id,
        running_total: p.value(),
        commitments: list,
        authorization: alloy_primitives::Bytes::from(vec![0xab; 65]),
    };
    let mut ops = p.commits.clone();
    ops.extend(other.commits.clone());
    ops.push(wallet_code_resolve(other.orders.clone()));
    match run_both(&batch(ops)) {
        Err(KernelError::OrderNotCommitted(h)) => assert_eq!(
            h,
            order_hash(&p.id, &other.orders[0]),
            "the first listed order"
        ),
        other => panic!("expected OrderNotCommitted, got {other:?}"),
    }
    // The same entry listing the process's own orders resolves.
    let mut ops = p.commits.clone();
    ops.extend(other.commits.clone());
    ops.push(wallet_code_resolve(p.orders.clone()));
    let (_, positions, _) = run_both(&batch(ops)).expect("the process's own orders resolve");
    // A batch of commits alone pays nobody: a payout shows the entry resolved.
    assert!(
        positions.iter().any(|n| n.payout > U256::ZERO),
        "the resolution pays"
    );
}

#[test]
fn a_correct_resolve_list_in_another_sequence_resolves_alike() {
    let p = process(3, 6);
    let mut in_order = resolve_list(&p, p.pick(&[0, 1, 2])).expect("committed sequence");
    let mut reversed = resolve_list(&p, p.pick(&[2, 0, 1])).expect("another sequence");
    in_order.sort_by_key(|n| n.user);
    reversed.sort_by_key(|n| n.user);
    assert_eq!(in_order.len(), reversed.len());
    for (a, b) in in_order.iter().zip(reversed.iter()) {
        assert_eq!((a.user, a.deposit, a.payout), (b.user, b.deposit, b.payout));
    }
}

// ── Who resolves, and when ────────────────────────────────────────

#[test]
fn a_resolve_signed_by_a_wallet_that_is_not_the_root_buyer_is_refused() {
    let p = process(2, 7);
    for signer in [SELLER1_KEY, SELLER2_KEY, 0xBAD] {
        let mut ops = p.commits.clone();
        ops.push(resolve_op(p.id, p.value(), p.orders.clone(), signer));
        match run_both(&batch(ops)) {
            Err(KernelError::NotProcessBuyer) => {}
            other => panic!("signer {signer:#x}: expected NotProcessBuyer, got {other:?}"),
        }
    }
}

/// The same refusal where the signer's wallet sorts below the root buyer:
/// the process's buyer is 0xB0C's wallet and BUYER's key signs the resolve.
/// With the signers above, the refusal holds on both sides of the root buyer.
#[test]
fn a_resolve_signed_by_a_wallet_below_the_root_buyer_is_refused() {
    const ROOT_BUYER_KEY: u64 = 0xB0C;
    assert!(
        BUYER < address_of(ROOT_BUYER_KEY),
        "the signer's wallet sorts below the root buyer"
    );
    let p = process_of(ROOT_BUYER_KEY, 2, 10);
    let mut valid = p.commits.clone();
    valid.push(resolve_op(
        p.id,
        p.value(),
        p.orders.clone(),
        ROOT_BUYER_KEY,
    ));
    run_both(&batch(valid)).expect("the root buyer's resolve applies");

    let mut ops = p.commits.clone();
    ops.push(resolve_op(p.id, p.value(), p.orders.clone(), BUYER_KEY));
    match run_both(&batch(ops)) {
        Err(KernelError::NotProcessBuyer) => {}
        other => panic!("expected NotProcessBuyer, got {other:?}"),
    }
}

#[test]
fn a_resolve_of_a_resolved_process_is_refused() {
    let p = process(2, 8);
    let mut ops = p.commits.clone();
    ops.push(resolve_op(p.id, p.value(), p.orders.clone(), BUYER_KEY));
    ops.push(resolve_op(p.id, p.value(), p.orders.clone(), BUYER_KEY));
    match run_both(&batch(ops)) {
        Err(KernelError::NoActiveOrders) => {}
        other => panic!("expected NoActiveOrders, got {other:?}"),
    }
}

/// A resolve of a process no commit created: the process's orders are signed,
/// the resolve is signed by its buyer over its value, and the batch carries no
/// commit of it. `FigaroCore` refuses this `UnknownProcess` before it reads the
/// caller; the guest refuses it before it reads the signature.
#[test]
fn a_resolve_of_a_process_never_committed_is_refused() {
    let p = process(2, 9);
    let ops = vec![resolve_op(p.id, p.value(), p.orders.clone(), BUYER_KEY)];
    match run_both(&batch(ops)) {
        Err(KernelError::UnknownProcess) => {}
        other => panic!("expected UnknownProcess, got {other:?}"),
    }
}
