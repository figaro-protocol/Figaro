//! Rebuilding the state behind the verifier's root from the chain alone.
//!
//! Every batch `FigaroBatchVerifier.settleBatch` lands logs its operation
//! stream in `BatchOperations` (bound to public value 8 before it is logged)
//! with the clock and usage period its replay needs, and
//! names its previous and new root in `BatchSettled`, both in the same
//! transaction. So the state behind any root the verifier holds is a replay
//! of the verifier's own logs: from the empty state, each landed batch's
//! stream is applied in chain order under this chain's id and the verifier's
//! address, and the root the replay reaches must be the one the batch's
//! `BatchSettled` names. A relay holding nothing starts this way
//! (`REBUILD_FROM_CHAIN=1`); no other relay, file or call trace is
//! read, however the batch's call reached the verifier.

use alloy::providers::Provider;
use alloy::rpc::types::Filter;
use alloy::sol_types::SolEvent;
use alloy_primitives::{Address, B256};

use figaro_kernel::kernel::{apply_claims, apply_operations};
use figaro_kernel::operation_stream::decode_operation_stream;
use figaro_kernel::state::KernelState;
use figaro_kernel::types::KernelStateSnapshot;

use crate::submitter::IFigaroBatchVerifier;

/// Blocks read per log query.
const LOG_CHUNK: u64 = 5_000;

/// What a rebuild reached: the state, its root and the batches replayed.
pub struct Rebuilt {
    pub state: KernelStateSnapshot,
    pub root: B256,
    pub batches: u64,
}

/// Replay every batch the verifier landed, from `from_block` to the head,
/// and return the state behind the last root. Refuses, naming the batch, on
/// the first whose replay does not land on the root its `BatchSettled`
/// names, whose stream does not decode or apply, or whose two logs do not
/// pair up in one transaction.
pub async fn rebuild_from_chain(
    rpc_url: &str,
    verifier: Address,
    from_block: u64,
    chain_id: u64,
) -> Result<Rebuilt, String> {
    let provider = crate::submitter::read_provider(rpc_url)?;
    let contract = IFigaroBatchVerifier::new(verifier, &provider);
    let head = provider.get_block_number().await.map_err(|e| {
        format!(
            "block number read failed: {}",
            crate::api::without_urls(&e.to_string())
        )
    })?;

    let mut state = KernelState::new();
    let mut root = state.compute_root();
    let mut batches = 0u64;
    let mut from = from_block;
    while from <= head {
        let to = (from + LOG_CHUNK - 1).min(head);
        let filter = Filter::new()
            .address(verifier)
            .event_signature(vec![
                IFigaroBatchVerifier::BatchOperations::SIGNATURE_HASH,
                IFigaroBatchVerifier::BatchSettled::SIGNATURE_HASH,
            ])
            .from_block(from)
            .to_block(to);
        let mut logs = provider.get_logs(&filter).await.map_err(|e| {
            format!(
                "verifier log read failed ({from}..{to}): {}",
                crate::api::without_urls(&e.to_string())
            )
        })?;
        logs.sort_by_key(|l| (l.block_number, l.log_index));
        let mut pending: Option<(B256, IFigaroBatchVerifier::BatchOperations)> = None;
        for log in logs {
            let tx = log.transaction_hash.unwrap_or_default();
            if log.topic0() == Some(&IFigaroBatchVerifier::BatchOperations::SIGNATURE_HASH) {
                let ops = IFigaroBatchVerifier::BatchOperations::decode_log(&log.inner)
                    .map_err(|e| format!("{tx}: a BatchOperations log does not decode: {e}"))?;
                if let Some((lone_tx, lone)) = pending.replace((tx, ops.data)) {
                    return Err(unsettled(lone.batchId, lone_tx));
                }
                continue;
            }
            let settled = IFigaroBatchVerifier::BatchSettled::decode_log(&log.inner)
                .map_err(|e| format!("{tx}: a BatchSettled log does not decode: {e}"))?;
            let (ops_tx, ops) = pending.take().ok_or_else(|| {
                format!(
                    "batch {} in {tx} has no BatchOperations log before it",
                    settled.batchId
                )
            })?;
            if ops_tx != tx || ops.batchId != settled.batchId {
                return Err(format!(
                    "batch {} in {tx}: its BatchOperations log is another batch's",
                    settled.batchId
                ));
            }
            if settled.prevStateRoot != root {
                return Err(format!(
                    "batch {} in {tx} starts from {} but the replay holds {root}",
                    settled.batchId, settled.prevStateRoot
                ));
            }
            // A wallet-code attestation's entry moves no state, and the
            // replay applies nothing for it: the entries are parsed (a
            // malformed one fails the rebuild) and set aside.
            let (operations, _wallet_code_attestations, claims) =
                decode_operation_stream(&ops.operations).map_err(|e| {
                    format!("batch {} in {tx}: operation stream: {e}", settled.batchId)
                })?;
            apply_operations(
                &mut state,
                chain_id,
                verifier,
                ops.blockTimestamp,
                &operations,
            )
            .map_err(|e| {
                format!(
                    "batch {} in {tx}: the operations do not apply: {e:?}",
                    settled.batchId
                )
            })?;
            apply_claims(&state, chain_id, verifier, &claims).map_err(|e| {
                format!(
                    "batch {} in {tx}: the claims do not prove: {e:?}",
                    settled.batchId
                )
            })?;
            let reached = state.compute_root();
            if reached != settled.newStateRoot {
                return Err(format!(
                    "batch {} in {tx}: the replay reaches {reached}, the log names {}",
                    settled.batchId, settled.newStateRoot
                ));
            }
            root = reached;
            batches += 1;
        }
        // The verifier logs the two in one transaction, so a query never
        // ends between them.
        if let Some((lone_tx, lone)) = pending {
            return Err(unsettled(lone.batchId, lone_tx));
        }
        from = to + 1;
    }

    let on_chain = contract.stateRoot().call().await.map_err(|e| {
        format!(
            "stateRoot() call failed: {}",
            crate::api::without_urls(&e.to_string())
        )
    })?;
    if on_chain != root {
        return Err(format!(
            "the replay of {batches} batch(es) reaches {root}, the verifier holds {on_chain} (a batch landed after the logs were read, or before REBUILD_FROM_BLOCK)"
        ));
    }
    Ok(Rebuilt {
        state: state.to_snapshot(),
        root,
        batches,
    })
}

/// The refusal of a `BatchOperations` log with no `BatchSettled` after it in
/// its transaction: the logs read are not the chain's.
fn unsettled(batch_id: u64, tx: B256) -> String {
    format!("batch {batch_id} in {tx} has no BatchSettled log after its BatchOperations")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc_double::{call_of, hex_value, serve, unserved, RpcDouble};
    use alloy::primitives::LogData;
    use alloy::sol_types::SolCall;
    use figaro_kernel::kernel::apply_batch_with_state;
    use figaro_kernel::operation_stream::encode_operation_stream;
    use figaro_prove_test::{build_canonical_batch_input, CHAIN_ID, CORE};

    /// One log the double serves: its block, transaction and body.
    #[derive(Clone)]
    struct Logged {
        block: u64,
        tx: B256,
        data: LogData,
    }

    /// A JSON-RPC double for the verifier's history: the chain head, the
    /// listed logs and the root `stateRoot()` answers. The logs are the
    /// verifier's own.
    async fn verifier_double(head: u64, logs: Vec<Logged>, state_root: B256) -> RpcDouble {
        let logs = logs.into_iter().map(|l| (CORE, l)).collect();
        chain_logs_double(head, logs, state_root).await
    }

    /// The same double over logs of any address. As a node does, it serves
    /// the logs a query's filter selects: within its block range, from the
    /// address it names, and with a first topic among those it names; a
    /// query that names no address or no topic selects every one.
    async fn chain_logs_double(
        head: u64,
        logs: Vec<(Address, Logged)>,
        state_root: B256,
    ) -> RpcDouble {
        serve(move |method, params| match method {
            "eth_chainId" => Ok(serde_json::json!(format!("0x{CHAIN_ID:x}"))),
            "eth_blockNumber" => Ok(serde_json::json!(format!("0x{head:x}"))),
            "eth_getLogs" => {
                let block = |k: &str| {
                    u64::from_str_radix(params[0][k].as_str().unwrap().trim_start_matches("0x"), 16)
                        .unwrap()
                };
                let (from, to) = (block("fromBlock"), block("toBlock"));
                // A filter field is one value or a list of them.
                let one_of = |v: &serde_json::Value| -> Option<Vec<String>> {
                    match v {
                        serde_json::Value::Null => None,
                        serde_json::Value::Array(a) => Some(
                            a.iter()
                                .map(|x| x.as_str().unwrap().to_lowercase())
                                .collect(),
                        ),
                        x => Some(vec![x.as_str().unwrap().to_lowercase()]),
                    }
                };
                let addresses = one_of(&params[0]["address"]);
                let first_topics = one_of(&params[0]["topics"][0]);
                let served: Vec<serde_json::Value> = logs
                    .iter()
                    .enumerate()
                    .filter(|(_, (_, l))| (from..=to).contains(&l.block))
                    .filter(|(_, (address, _))| {
                        addresses
                            .as_ref()
                            .map_or(true, |a| a.contains(&format!("{address:#x}")))
                    })
                    .filter(|(_, (_, l))| {
                        first_topics.as_ref().map_or(true, |t| {
                            l.data
                                .topics()
                                .first()
                                .is_some_and(|topic| t.contains(&format!("{topic:#x}")))
                        })
                    })
                    .map(|(i, (address, l))| {
                        serde_json::json!({
                            "address": address,
                            "topics": l.data.topics(),
                            "data": hex_value(&l.data.data),
                            "blockNumber": format!("0x{:x}", l.block),
                            "blockHash": B256::with_last_byte(l.block as u8),
                            "transactionHash": l.tx,
                            "transactionIndex": "0x0",
                            "logIndex": format!("0x{i:x}"),
                            "removed": false,
                        })
                    })
                    .collect();
                Ok(serde_json::Value::Array(served))
            }
            "eth_call" => {
                let (to, input) = call_of(params);
                assert_eq!(to, CORE, "the root is the verifier's");
                assert_eq!(input[..4], IFigaroBatchVerifier::stateRootCall::SELECTOR);
                Ok(hex_value(state_root.as_slice()))
            }
            other => unserved(other),
        })
        .await
    }

    /// The canonical batch as the verifier logs it: its `BatchOperations`
    /// and `BatchSettled`, both in transaction `tx` of `block`, and the root
    /// the batch reaches.
    fn landed_canonical_batch(block: u64, tx: B256) -> (Vec<Logged>, B256, B256) {
        landed_batch(&build_canonical_batch_input(), block, tx)
    }

    /// `input` as the verifier logs it once it lands as batch 1: its
    /// `BatchOperations` and `BatchSettled`, both in transaction `tx` of
    /// `block`, the root it starts from and the root it reaches.
    fn landed_batch(
        input: &figaro_kernel::types::BatchInput,
        block: u64,
        tx: B256,
    ) -> (Vec<Logged>, B256, B256) {
        let (pv, positions, _, _) = apply_batch_with_state(input).expect("the batch applies");
        let operations = IFigaroBatchVerifier::BatchOperations {
            batchId: 1,
            blockTimestamp: input.block_timestamp,
            usagePeriod: input.usage_period,
            provenanceLeaf: figaro_kernel::kernel::PROVENANCE_LEAF_KEY,
            operations: encode_operation_stream(&input.operations, &input.usage_claims).into(),
        };
        let landed = IFigaroBatchVerifier::BatchSettled {
            batchId: 1,
            prevStateRoot: pv.prev_state_root,
            newStateRoot: pv.new_state_root,
            positionCount: alloy::primitives::U256::from(positions.len()),
        };
        (
            vec![
                Logged {
                    block,
                    tx,
                    data: operations.encode_log_data(),
                },
                Logged {
                    block,
                    tx,
                    data: landed.encode_log_data(),
                },
            ],
            pv.prev_state_root,
            pv.new_state_root,
        )
    }

    // The state behind the verifier's root is rebuilt from its logs alone:
    // the landed batch's stream is replayed from the empty state onto the
    // root its `BatchSettled` names and the verifier holds, across more than
    // one log query.
    #[tokio::test]
    async fn the_state_behind_the_verifiers_root_is_rebuilt_from_its_logs() {
        let block = LOG_CHUNK + 7;
        let (logs, empty, reached) = landed_canonical_batch(block, B256::repeat_byte(0x7a));
        assert_eq!(
            empty,
            KernelState::new().compute_root(),
            "the batch starts from the empty state"
        );
        let double = verifier_double(block + 1, logs, reached).await;

        let rebuilt = rebuild_from_chain(&double.url, CORE, 0, CHAIN_ID)
            .await
            .expect("the replay lands");
        assert_eq!(rebuilt.batches, 1);
        assert_eq!(rebuilt.root, reached);
        assert_eq!(
            KernelState::from_snapshot(&rebuilt.state).compute_root(),
            reached,
            "the state is the root's"
        );
        assert_eq!(
            double.calls_to("eth_getLogs").len(),
            2,
            "the history is read in chunks"
        );
    }

    // The query selects the verifier's two events and nothing else: in the
    // same block another contract logs a `BatchOperations` of its own and
    // the verifier logs a third event. A node serves what the filter names,
    // so a query that dropped its address would replay the other contract's
    // stream, and one that dropped its topics would read the third event as a
    // `BatchSettled`; either fails the rebuild.
    #[tokio::test]
    async fn the_query_reads_only_the_verifier_s_two_events() {
        let block = 9;
        let tx = B256::repeat_byte(0x7a);
        let (logs, _, reached) = landed_canonical_batch(block, tx);
        let impostor = Address::repeat_byte(0xEE);
        let foreign = IFigaroBatchVerifier::BatchOperations {
            batchId: 1,
            blockTimestamp: 1,
            usagePeriod: 0,
            provenanceLeaf: B256::ZERO,
            operations: vec![0xFFu8; 3].into(),
        };
        let other_event =
            LogData::new_unchecked(vec![B256::repeat_byte(0xAB)], vec![0u8; 32].into());
        let mut served = vec![(
            impostor,
            Logged {
                block,
                tx,
                data: foreign.encode_log_data(),
            },
        )];
        served.extend(logs.into_iter().map(|l| (CORE, l)));
        served.push((
            CORE,
            Logged {
                block,
                tx,
                data: other_event,
            },
        ));
        let double = chain_logs_double(block + 1, served, reached).await;

        let rebuilt = rebuild_from_chain(&double.url, CORE, 0, CHAIN_ID)
            .await
            .expect("the replay reads the verifier's two events alone");
        assert_eq!(rebuilt.batches, 1);
        assert_eq!(rebuilt.root, reached);
    }

    // The stream's resolve entry carries no word for the signed cumulative
    // value: the relay's replay derives it as the sum of the listed payments.
    // With two orders that sum is neither order's payment, so only that
    // derivation recovers the buyer's signature, and the rebuilt state lands
    // on the root the batch reached.
    #[tokio::test]
    async fn a_two_order_resolve_is_rebuilt_from_its_stream_to_the_batch_s_root() {
        use figaro_kernel::eip712::{domain_separator, resolve_struct_hash, typed_data_hash};
        use figaro_kernel::types::{Commitment, KernelOp};
        use figaro_prove_test::{make_signing_key, sign_digest, signed_commit_of, BUYER_KEY};
        let canonical = build_canonical_batch_input();
        let root_op = canonical.operations[0].clone();
        let KernelOp::Commit {
            commitment: root, ..
        } = &root_op
        else {
            panic!("the canonical batch opens on its commit");
        };
        let domain = domain_separator(CHAIN_ID, CORE);
        let (_, process_id) = figaro_kernel::kernel::derive_commitment_ids(&domain, root);
        let payment = alloy::primitives::U256::from(7u64);
        let sub = Commitment {
            process_id,
            payment,
            running_total: root.payment + payment,
            salt: root.salt + alloy::primitives::U256::from(1u64),
            ..root.clone()
        };
        let resolve = KernelOp::Resolve {
            process_id,
            running_total: sub.running_total,
            commitments: vec![root.clone(), sub.clone()],
            buyer_sig: sign_digest(
                &make_signing_key(BUYER_KEY),
                &typed_data_hash(
                    &domain,
                    &resolve_struct_hash(&process_id, &sub.running_total),
                ),
            ),
        };
        let input = figaro_kernel::types::BatchInput {
            operations: vec![root_op.clone(), signed_commit_of(&sub), resolve],
            usage_claims: vec![],
            ..canonical
        };
        let block = 9;
        let (logs, _, reached) = landed_batch(&input, block, B256::repeat_byte(0x7b));
        let double = verifier_double(block + 1, logs, reached).await;

        let rebuilt = rebuild_from_chain(&double.url, CORE, 0, CHAIN_ID)
            .await
            .expect("the replayed resolve recovers the buyer and applies");
        assert_eq!(rebuilt.batches, 1);
        assert_eq!(rebuilt.root, reached);
        assert_eq!(
            KernelState::from_snapshot(&rebuilt.state).compute_root(),
            reached,
            "the replay lands on the committed root"
        );
    }

    // An empty history rebuilds the empty state, and only when the verifier
    // holds the empty root.
    #[tokio::test]
    async fn an_empty_history_is_the_empty_state() {
        let empty = KernelState::new().compute_root();
        let double = verifier_double(3, vec![], empty).await;
        let rebuilt = rebuild_from_chain(&double.url, CORE, 0, CHAIN_ID)
            .await
            .expect("nothing to replay");
        assert_eq!((rebuilt.batches, rebuilt.root), (0, empty));
    }

    // Each refusal names what broke: a replay that reaches another root than
    // the log names, a batch starting from a root the replay does not hold,
    // a `BatchSettled` with no `BatchOperations` before it or with another
    // transaction's, and a verifier holding a root the replay did not reach.
    #[tokio::test]
    async fn a_history_that_does_not_replay_is_refused_naming_the_batch() {
        let tx = B256::repeat_byte(0x7a);
        let (logs, prev, reached) = landed_canonical_batch(5, tx);
        let landed = |prev: B256, new: B256| {
            IFigaroBatchVerifier::BatchSettled {
                batchId: 1,
                prevStateRoot: prev,
                newStateRoot: new,
                positionCount: alloy::primitives::U256::from(2),
            }
            .encode_log_data()
        };
        let other = B256::repeat_byte(0x99);

        let cases: Vec<(Vec<Logged>, B256, &str)> = vec![
            (
                vec![
                    logs[0].clone(),
                    Logged {
                        data: landed(prev, other),
                        ..logs[1].clone()
                    },
                ],
                other,
                "the replay reaches",
            ),
            (
                vec![
                    logs[0].clone(),
                    Logged {
                        data: landed(other, reached),
                        ..logs[1].clone()
                    },
                ],
                reached,
                "starts from",
            ),
            (vec![logs[1].clone()], reached, "has no BatchOperations log"),
            (
                vec![
                    logs[0].clone(),
                    Logged {
                        tx: B256::repeat_byte(0x7b),
                        ..logs[1].clone()
                    },
                ],
                reached,
                "another batch's",
            ),
            (logs.clone(), other, "the verifier holds"),
        ];
        for (logs, held, refusal) in cases {
            let double = verifier_double(6, logs, held).await;
            let err = rebuild_from_chain(&double.url, CORE, 0, CHAIN_ID)
                .await
                .err()
                .expect("refused");
            assert!(err.contains(refusal), "expected {refusal:?}: {err}");
        }
    }

    // A reorg between the log read and the `stateRoot()` read: the logs show
    // the batch, and the chain the root is read from no longer holds it (the
    // verifier is back on the batch's previous root) or holds another batch
    // in its place. The replay is never taken as the verifier's state.
    #[tokio::test]
    async fn a_reorg_between_the_log_read_and_the_root_read_is_refused() {
        let (logs, prev, _) = landed_canonical_batch(5, B256::repeat_byte(0x7a));
        for held in [prev, B256::repeat_byte(0x99)] {
            let double = verifier_double(6, logs.clone(), held).await;
            let err = rebuild_from_chain(&double.url, CORE, 0, CHAIN_ID)
                .await
                .err()
                .expect("refused");
            assert!(err.contains("the verifier holds"), "{err}");
            assert_eq!(
                double.calls_to("eth_call").len(),
                1,
                "the root is read after the logs"
            );
        }
    }

    // A batch on each side of a chunk boundary: the canonical batch in the
    // last block of the first query, a batch of nothing in the first block of
    // the second, which is the head. Each is replayed exactly once.
    #[tokio::test]
    async fn the_batches_on_either_side_of_a_chunk_boundary_are_each_replayed_once() {
        let (mut logs, _, reached) = landed_canonical_batch(LOG_CHUNK - 1, B256::repeat_byte(0x7a));
        let tx = B256::repeat_byte(0x7c);
        let nothing = IFigaroBatchVerifier::BatchOperations {
            batchId: 2,
            blockTimestamp: build_canonical_batch_input().block_timestamp,
            usagePeriod: 0,
            provenanceLeaf: figaro_kernel::kernel::PROVENANCE_LEAF_KEY,
            operations: Vec::new().into(),
        };
        let settled = IFigaroBatchVerifier::BatchSettled {
            batchId: 2,
            prevStateRoot: reached,
            newStateRoot: reached,
            positionCount: alloy::primitives::U256::ZERO,
        };
        logs.push(Logged {
            block: LOG_CHUNK,
            tx,
            data: nothing.encode_log_data(),
        });
        logs.push(Logged {
            block: LOG_CHUNK,
            tx,
            data: settled.encode_log_data(),
        });
        let double = verifier_double(LOG_CHUNK, logs, reached).await;

        let rebuilt = rebuild_from_chain(&double.url, CORE, 0, CHAIN_ID)
            .await
            .expect("the replay lands");
        assert_eq!(
            (rebuilt.batches, rebuilt.root),
            (2, reached),
            "each batch replayed once"
        );
        let ranges: Vec<(String, String)> = double
            .calls_to("eth_getLogs")
            .iter()
            .map(|p| {
                (
                    p[0]["fromBlock"].as_str().unwrap().to_string(),
                    p[0]["toBlock"].as_str().unwrap().to_string(),
                )
            })
            .collect();
        assert_eq!(
            ranges,
            vec![
                ("0x0".to_string(), format!("0x{:x}", LOG_CHUNK - 1)),
                (format!("0x{LOG_CHUNK:x}"), format!("0x{LOG_CHUNK:x}")),
            ],
            "two queries meeting at the boundary, neither overlapping nor leaving a gap"
        );
    }

    // A `BatchOperations` without its `BatchSettled` is refused naming the
    // batch: alone at the end of a query, or followed by another batch's
    // `BatchOperations`. The verifier logs the two in one transaction, so a
    // lone one means the logs read are not the chain's.
    #[tokio::test]
    async fn a_batch_operations_without_its_batch_settled_is_refused_naming_the_batch() {
        let (logs, _, reached) = landed_canonical_batch(5, B256::repeat_byte(0x7a));
        let alone = vec![logs[0].clone()];
        let followed = vec![
            logs[0].clone(),
            Logged {
                tx: B256::repeat_byte(0x7b),
                ..logs[0].clone()
            },
            logs[1].clone(),
        ];
        for logs in [alone, followed] {
            let double = verifier_double(6, logs, reached).await;
            let err = rebuild_from_chain(&double.url, CORE, 0, CHAIN_ID)
                .await
                .err()
                .expect("refused");
            assert!(
                err.contains("batch 1") && err.contains("has no BatchSettled"),
                "{err}"
            );
        }
    }

    // A chain that cannot be read is an error whose text carries no URL.
    #[tokio::test]
    async fn a_failed_read_carries_no_url() {
        let err = rebuild_from_chain("http://127.0.0.1:1/v2/SECRETKEY", CORE, 0, CHAIN_ID)
            .await
            .err()
            .expect("refused");
        assert!(err.starts_with("block number read failed"), "{err}");
        assert!(
            !err.contains("SECRETKEY") && !err.contains("127.0.0.1"),
            "{err}"
        );
    }
}
