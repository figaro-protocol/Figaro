//! The model's traces, replayed through the Rust mirror directly.
//!
//! `test/fixtures/tlc-traces.json` is TLC's random simulation of the Core's
//! model (`formal/FigaroCore.tla` under `formal/MC.cfg`, written by
//! `scripts/export-tlc-traces.sh`): one row per step, the action (a root
//! commit, an extension, a resolution), its parties and amounts, and the
//! model's state after it. `CoreBatchEquivalenceTest` (Foundry) and the SDK's
//! `batch-traces-e2e` replay the same traces; until this file no Rust test
//! read them, so the model reached the rules crate only through the relay
//! and the ELF.
//!
//! Each step is signed with a key per model party and applied as a batch of
//! its own through both entries of the rules (`common::run_both_with_state`:
//! the relay's native run and the proof program's run on the witness). After
//! every step each party's wallet, the contract's holding, and each process's
//! cumulative value and open-order count are held to the model's row. Then
//! the whole trace runs as one batch, and the netted positions must leave
//! every wallet where the model's last row leaves it.
//!
//! The model is independent of the mirror: TLC computes its balances from
//! the TLA+ specification, never from this crate.
use std::collections::BTreeMap;

use alloy_primitives::{keccak256, Address, B256, U256};

use figaro_kernel::eip712::*;
use figaro_kernel::kernel::derive_commitment_ids;
use figaro_kernel::types::*;

mod common;
use common::{
    empty_snapshot, key_address, make_signing_key, run_both_with_state, sign_digest, BUYER_KEY,
    CHAIN_ID, CORE, SELLER1_KEY, SELLER2_KEY, TOKEN,
};

/// The model's parties in its order (`parties`: b1, b2, s1, s2), each with
/// the secret that signs for it here.
const PARTY_KEYS: [u64; 4] = [BUYER_KEY, 0xB0D, SELLER1_KEY, SELLER2_KEY];

// The fixture's columns.
const ACTION: usize = 0;
const PID: usize = 1;
const BUYER_COL: usize = 2;
const SELLER_COL: usize = 3;
const PAYMENT: usize = 4;
const RUNNING_TOTAL: usize = 5;
const WALLETS: usize = 6; // four columns, one per party
const CONTRACT: usize = 10;
const PROCESSES: usize = 11; // (runningTotal, activeCount) for model pids 1 and 2

fn domain() -> B256 {
    domain_separator(CHAIN_ID, CORE)
}

fn party(i: u64) -> Address {
    key_address(&make_signing_key(PARTY_KEYS[i as usize]))
}

fn sign(party_index: u64, digest: &B256) -> Signature {
    sign_digest(&make_signing_key(PARTY_KEYS[party_index as usize]), digest)
}

fn batch(operations: Vec<KernelOp>, prev_state: KernelStateSnapshot) -> BatchInput {
    BatchInput {
        chain_id: CHAIN_ID,
        verifying_contract: CORE,
        block_timestamp: 1000,
        operations,
        prev_state,
        usage_claims: vec![],
        usage_period: 0,
    }
}

/// A trace's steps turned into operations, the model's process ids carried
/// to the mirror's: each operation beside the row it came from.
fn operations_of(source: &str, rows: &[Vec<u64>]) -> Vec<KernelOp> {
    let mut pids: BTreeMap<u64, B256> = BTreeMap::new();
    let mut open: BTreeMap<u64, Vec<Commitment>> = BTreeMap::new();
    let mut ops = Vec::new();
    for (step, row) in rows.iter().enumerate() {
        let model_pid = row[PID];
        match row[ACTION] {
            0 | 1 => {
                let root = row[ACTION] == 0;
                let c = Commitment {
                    process_id: if root {
                        B256::ZERO
                    } else {
                        *pids
                            .get(&model_pid)
                            .expect("an extension of a known process")
                    },
                    buyer: party(row[BUYER_COL]),
                    seller: party(row[SELLER_COL]),
                    token: TOKEN,
                    payment: U256::from(row[PAYMENT]),
                    running_total: U256::from(row[RUNNING_TOTAL]),
                    checkout_hash: keccak256(format!("tlc {source} step {step}").as_bytes()),
                    salt: U256::from(step as u64 + 1),
                    commit_deadline: U256::from(2000u64),
                };
                if root {
                    let (_, pid) = derive_commitment_ids(&domain(), &c);
                    pids.insert(model_pid, pid);
                    open.insert(model_pid, vec![]);
                }
                open.get_mut(&model_pid).unwrap().push(c.clone());
                let digest = typed_data_hash(&domain(), &commitment_struct_hash(&c));
                ops.push(KernelOp::Commit {
                    buyer_sig: sign(row[BUYER_COL], &digest),
                    seller_sig: sign(row[SELLER_COL], &digest),
                    commitment: c,
                });
            }
            2 => {
                let pid = pids[&model_pid];
                let running_total = U256::from(row[RUNNING_TOTAL]);
                let digest = typed_data_hash(&domain(), &resolve_struct_hash(&pid, &running_total));
                ops.push(KernelOp::Resolve {
                    process_id: pid,
                    running_total,
                    commitments: open[&model_pid].clone(),
                    buyer_sig: sign(row[BUYER_COL], &digest),
                });
            }
            a => panic!("{source} step {step}: unknown action {a}"),
        }
    }
    ops
}

/// Each wallet after `positions`, from `wallets` before them.
fn apply_positions(wallets: &mut [i128; 4], contract: &mut i128, positions: &[NetPosition]) {
    for p in positions {
        assert_eq!(p.token, TOKEN, "one token in every trace");
        let i = (0..4u64)
            .find(|&i| party(i) == p.user)
            .unwrap_or_else(|| panic!("a position for {} who is no party", p.user));
        let deposit = p.deposit.to::<u128>() as i128;
        let payout = p.payout.to::<u128>() as i128;
        wallets[i as usize] += payout - deposit;
        *contract += deposit - payout;
    }
}

fn traces() -> (i128, Vec<(String, Vec<Vec<u64>>)>) {
    let f = common::fixture("tlc-traces.json");
    let initial = f["initialBalance"].as_i64().expect("initialBalance") as i128;
    let parties: Vec<&str> = f["parties"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap())
        .collect();
    assert_eq!(
        parties,
        ["b1", "b2", "s1", "s2"],
        "the parties this file signs for"
    );
    let traces: Vec<_> = f["traces"]
        .as_array()
        .expect("traces")
        .iter()
        .map(|t| {
            let rows = t["rows"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| {
                    r.as_array()
                        .unwrap()
                        .iter()
                        .map(|v| v.as_u64().expect("a natural"))
                        .collect::<Vec<u64>>()
                })
                .collect();
            (t["source"].as_str().unwrap().to_string(), rows)
        })
        .collect();
    assert_eq!(
        traces.len() as u64,
        f["traceCount"].as_u64().unwrap(),
        "every trace the fixture counts"
    );
    (initial, traces)
}

/// Step by step: every wallet, the contract's holding and each process's
/// state match the model after every step.
#[test]
fn the_mirror_reaches_the_model_s_state_after_every_step_of_every_trace() {
    let (initial, traces) = traces();
    let mut steps = 0usize;
    let mut resolutions = 0usize;
    for (source, rows) in &traces {
        let ops = operations_of(source, rows);
        let mut state = empty_snapshot();
        let mut wallets = [initial; 4];
        let mut contract: i128 = 0;
        let mut pids: BTreeMap<u64, B256> = BTreeMap::new();
        for (step, (row, op)) in rows.iter().zip(ops).enumerate() {
            if let KernelOp::Commit { commitment, .. } = &op {
                if commitment.process_id == B256::ZERO {
                    pids.insert(row[PID], derive_commitment_ids(&domain(), commitment).1);
                }
            } else {
                resolutions += 1;
            }
            let (_pv, positions, _events, next) = run_both_with_state(&batch(vec![op], state))
                .unwrap_or_else(|e| {
                    panic!("{source} step {step}: the model's step refused: {e:?}")
                });
            apply_positions(&mut wallets, &mut contract, &positions);
            for i in 0..4 {
                assert_eq!(
                    wallets[i],
                    row[WALLETS + i] as i128,
                    "{source} step {step}: party {i}'s wallet"
                );
            }
            assert_eq!(
                contract, row[CONTRACT] as i128,
                "{source} step {step}: the contract's holding"
            );
            for model_pid in 1..=2u64 {
                let col = PROCESSES + 2 * (model_pid as usize - 1);
                let (rt, active) = match pids.get(&model_pid) {
                    Some(pid) => {
                        let ps = next.process(pid).unwrap().expect("a committed process");
                        (ps.running_total, ps.active_order_count)
                    }
                    None => (U256::ZERO, 0),
                };
                assert_eq!(
                    rt,
                    U256::from(row[col]),
                    "{source} step {step}: process {model_pid}'s running total"
                );
                assert_eq!(
                    active,
                    row[col + 1],
                    "{source} step {step}: process {model_pid}'s open orders"
                );
            }
            state = next.to_snapshot();
            steps += 1;
        }
    }
    assert_eq!(steps, 680, "every step of the fixture ran");
    assert!(resolutions > 0, "the traces resolve processes");
}

/// One batch per trace: the netted positions leave every wallet and the
/// contract where the model's last row leaves them.
#[test]
fn each_trace_as_one_batch_nets_to_the_model_s_last_state() {
    let (initial, traces) = traces();
    for (source, rows) in &traces {
        let ops = operations_of(source, rows);
        let (_pv, positions, _events, _next) = run_both_with_state(&batch(ops, empty_snapshot()))
            .unwrap_or_else(|e| panic!("{source}: the model's trace refused: {e:?}"));
        let mut wallets = [initial; 4];
        let mut contract: i128 = 0;
        apply_positions(&mut wallets, &mut contract, &positions);
        let last = rows.last().expect("a trace has a step");
        for i in 0..4 {
            assert_eq!(
                wallets[i],
                last[WALLETS + i] as i128,
                "{source}: party {i}'s wallet at the end"
            );
        }
        assert_eq!(
            contract, last[CONTRACT] as i128,
            "{source}: the contract's holding"
        );
    }
}
