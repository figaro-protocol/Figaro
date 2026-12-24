/**
 * The analyst's sync reads both paths: a trade resolved on `FigaroCore` and a
 * trade resolved in a batch on `FigaroBatchVerifier` land in one corpus.
 *
 * The verifier emits the Core's own `OrderCommitted`, `OrderResolved` and
 * `ProcessResolved` for every batched order under its own address, and
 * re-emits a batched attestation as the coordinator's `Attestation`. The two
 * paths share no state, so a sync that reads the Core and the coordinator
 * alone loses every batched trade.
 *
 * Here a local JSON-RPC node answers `eth_blockNumber` and `eth_getLogs` from
 * raw logs (topics and ABI-encoded data), each filtered by the address the
 * request names, so `syncCorpus` runs as shipped: its own client, the SDK's
 * readers, the projections and the answers. Nothing is fetched from a
 * gateway (`recoverSubstance: false`).
 *
 * The record names no swap coordinator, and none is needed: the node also
 * answers each commit's receipt, and the direct trade's seller funded its bond
 * through a coordinator a stranger deployed. The sync reads that coordinator
 * from the receipt and asks it for its `permit2()` and `router()`.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, toHex } from "viem";
import { ATTESTATION_COORDINATOR_ABI, CORE_ABI, ERC20_ABI, WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI } from "@figaro-protocol/sdk";
import { corpusStatus, corroborateEndpoints, marketShapeAnswer, syncCorpus, tradeStory, walletRecordAnswer } from "../analyst.mjs";

const CORE = "0x000000000000000000000000000000000000c0de";
const COORDINATOR = "0x000000000000000000000000000000000000a77e";
const VERIFIER = "0x000000000000000000000000000000000000ba7c";
const BUYER = "0x1111111111111111111111111111111111111111";
const SELLER = "0x2222222222222222222222222222222222222222";
const TOKEN = "0x4444444444444444444444444444444444444444";
const CLAUSE_KEY = `0x${"cc".repeat(32)}`;
const word = (n) => `0x${n.toString(16).padStart(64, "0")}`;

const DIRECT_PROCESS = word(0xd1);
const DIRECT_ORDER = word(0xd2);
const BATCH_PROCESS = word(0xb1);
const BATCH_ORDER = word(0xb2);
const LATEST = 40n;

/** One raw log of `eventName`, as a node returns it. */
function raw(address, abi, eventName, args, blockNumber, logIndex, txIndex) {
    const item = abi.find((x) => x.type === "event" && x.name === eventName);
    const unindexed = item.inputs.filter((i) => !i.indexed);
    return {
        address,
        topics: encodeEventTopics({ abi: [item], eventName, args }),
        data: encodeAbiParameters(unindexed, unindexed.map((i) => args[i.name])),
        blockNumber: toHex(blockNumber),
        logIndex: toHex(logIndex),
        transactionHash: word(0xf000 + txIndex),
        transactionIndex: "0x0",
        blockHash: word(blockNumber),
        removed: false,
    };
}

/** One trade on a path: its commit, an attestation by the seller, and the
 *  buyer's resolution, each from that path's emitters. */
function trade({ orderEmitter, attestationEmitter, processId, orderHash, payment, at }) {
    return [
        raw(orderEmitter, CORE_ABI, "OrderCommitted", {
            orderHash, processId, buyer: BUYER, seller: SELLER, token: TOKEN, payment,
            runningTotal: payment, checkoutHash: word(0xee), salt: 1n, commitDeadline: 9_999_999_999n,
        }, at, 0, at),
        raw(attestationEmitter, ATTESTATION_COORDINATOR_ABI, "Attestation", {
            orderHash, processId, attester: SELLER, clauseId: CLAUSE_KEY, stage: 1, contentRef: word(0xabc0 + at),
        }, at + 1, 0, at + 1),
        raw(orderEmitter, CORE_ABI, "OrderResolved", {
            orderHash, processId, sellerPayout: 3n * payment, buyerPayout: payment,
        }, at + 2, 0, at + 2),
        raw(orderEmitter, CORE_ABI, "ProcessResolved", { processId, buyer: BUYER, orderCount: 1n }, at + 2, 1, at + 2),
    ];
}

const LOGS = [
    ...trade({ orderEmitter: CORE, attestationEmitter: COORDINATOR, processId: DIRECT_PROCESS, orderHash: DIRECT_ORDER, payment: 100n, at: 10 }),
    // On the batch path the verifier emits the order events and the attestation.
    ...trade({ orderEmitter: VERIFIER, attestationEmitter: VERIFIER, processId: BATCH_PROCESS, orderHash: BATCH_ORDER, payment: 70n, at: 20 }),
];

// The direct trade's seller holds another token and funded its bond through
// a swap coordinator no record names: the transfers its commit's receipt
// carries beside the `OrderCommitted`, in the coordinator's order.
const SWAPPER = "0x0000000000000000000000000000000000005a7e";
const VENUE = "0x00000000000000000000000000000000000000e1";
const OTHER_TOKEN = "0x5555555555555555555555555555555555555555";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const ROUTER = "0x00000000000000000000000000000000000000a9";
const DIRECT_COMMIT_TX = word(0xf000 + 10);
const transfer = (token, from, to, value) => ({
    address: token,
    topics: encodeEventTopics({ abi: ERC20_ABI, eventName: "Transfer", args: { from, to } }),
    data: encodeAbiParameters([{ type: "uint256" }], [value]),
    blockNumber: toHex(10),
    logIndex: "0x0",
    transactionHash: DIRECT_COMMIT_TX,
    transactionIndex: "0x0",
    blockHash: word(10),
    removed: false,
});
const FUNDING_TRANSFERS = [
    transfer(OTHER_TOKEN, SELLER, SWAPPER, 40n),
    transfer(OTHER_TOKEN, SWAPPER, VENUE, 40n),
    transfer(TOKEN, VENUE, SWAPPER, 200n),
    transfer(TOKEN, SWAPPER, SELLER, 200n),
];

/** A transaction's receipt as a node returns it: the funding transfers of
 *  the direct commit, then the logs the transaction emitted. */
function receiptOf(hash) {
    const logs = [
        ...(hash === DIRECT_COMMIT_TX ? FUNDING_TRANSFERS : []),
        ...LOGS.filter((l) => l.transactionHash === hash),
    ].map((l, i) => ({ ...l, logIndex: toHex(i) }));
    if (logs.length === 0) return null;
    return {
        transactionHash: hash, transactionIndex: "0x0", blockHash: logs[0].blockHash, blockNumber: logs[0].blockNumber,
        from: BUYER, to: CORE, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1",
        contractAddress: null, logs, logsBloom: `0x${"00".repeat(256)}`, status: "0x1", type: "0x2",
    };
}

/** What a contract answers a call: the stranger's coordinator states its
 *  Permit2 and its router, and every other address reverts. */
function callAnswer({ to, data }) {
    if (String(to).toLowerCase() !== SWAPPER) throw new Error("execution reverted");
    const { functionName } = decodeFunctionData({ abi: WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI, data });
    return encodeAbiParameters([{ type: "address" }], [functionName === "permit2" ? PERMIT2 : ROUTER]);
}

let server;
let rpcUrl;
const asked = [];

before(async () => {
    server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
            const calls = JSON.parse(body);
            const answer = (call) => {
                if (call.method === "eth_blockNumber") return toHex(LATEST);
                if (call.method === "eth_chainId") return toHex(31337);
                if (call.method === "eth_getLogs") {
                    const { address, fromBlock, toBlock } = call.params[0];
                    asked.push(String(address).toLowerCase());
                    return LOGS.filter((l) => l.address.toLowerCase() === String(address).toLowerCase()
                        && BigInt(l.blockNumber) >= BigInt(fromBlock) && BigInt(l.blockNumber) <= BigInt(toBlock));
                }
                if (call.method === "eth_getTransactionReceipt") return receiptOf(call.params[0]);
                if (call.method === "eth_call") return callAnswer(call.params[0]);
                throw new Error(`unexpected ${call.method}`);
            };
            const reply = (call) => {
                try { return { jsonrpc: "2.0", id: call.id, result: answer(call) }; }
                catch (e) { return { jsonrpc: "2.0", id: call.id, error: { code: -32601, message: e.message } }; }
            };
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(Array.isArray(calls) ? calls.map(reply) : reply(calls)));
        });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    rpcUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const RECORD = {
    chainId: 31337,
    deploymentBlock: 0,
    figaroCore: CORE,
    attestationCoordinator: COORDINATOR,
    batchVerifier: VERIFIER,
};

test("the sync reads the verifier's order events and attestations beside the Core's and the coordinator's", async () => {
    asked.length = 0;
    const corpus = await syncCorpus({ rpcUrl, deploymentRecord: RECORD, recoverSubstance: false, gateways: [] });
    for (const address of [CORE, COORDINATOR, VERIFIER]) {
        assert.ok(asked.includes(address), `the sync asked the node for ${address}'s logs`);
    }
    const status = corpusStatus(corpus);
    assert.equal(status.orderCommitted, 2, "one commit on each path");
    assert.equal(status.orderResolved, 2, "one order resolution on each path");
    assert.equal(status.processResolved, 2, "one process resolution on each path");
    assert.deepEqual(status.attestationsByUniverse, { direct: 1, batch: 1 });
    // Matched as a set: the order of two events within one order is the
    // emitter's, and nothing here reads it.
    assert.deepEqual(
        new Set(corpus.core.orderCommitted.map((o) => o.orderHash)),
        new Set([DIRECT_ORDER, BATCH_ORDER]),
    );
});

test("a commit funded through a coordinator no record names: its leg is read from the commit's own receipt", async () => {
    const corpus = await syncCorpus({ rpcUrl, deploymentRecord: RECORD, recoverSubstance: false, gateways: [] });
    assert.equal(corpus.unreadReceipts, 0);
    assert.equal(corpus.unreadFundingTransactions, 0);
    assert.equal(corpus.fundingLegs.length, 1, "the direct commit's seller funded its bond; the batched commit is plain");
    const [leg] = corpus.fundingLegs;
    assert.equal(leg.venue.toLowerCase(), VENUE);
    assert.deepEqual(
        { ...leg.payload, party: leg.payload.party.toLowerCase(), tokenIn: leg.payload.tokenIn.toLowerCase(), tokenOut: leg.payload.tokenOut.toLowerCase() },
        { party: SELLER, tokenIn: OTHER_TOKEN, tokenOut: TOKEN, amountIn: 40n, amountOut: 200n },
    );
    const edge = corpus.graphs.valueFlow.edges.find((e) => e.basis === "composition-derived");
    assert.equal(edge.legCount, 1, "the leg is an edge between the two denominations");
});

test("a record that names another coordinator changes nothing: the leg's coordinator is the receipt's", async () => {
    const corpus = await syncCorpus({
        rpcUrl, recoverSubstance: false, gateways: [],
        deploymentRecord: { ...RECORD, witnessSwapAndCommitCoordinator: "0x000000000000000000000000000000000000c00d" },
    });
    assert.equal(corpus.fundingLegs.length, 1);
});

test("the batched process answers trade-story as the direct one does: resolved, with the chain's payouts and its attestation tagged batch", async () => {
    const corpus = await syncCorpus({ rpcUrl, deploymentRecord: RECORD, recoverSubstance: false, gateways: [] });
    const direct = tradeStory(corpus, DIRECT_PROCESS);
    const batched = tradeStory(corpus, BATCH_PROCESS);
    for (const [story, payment, universe] of [[direct, 100n, "direct"], [batched, 70n, "batch"]]) {
        assert.equal(story.found, true, `the ${universe} process is in the corpus`);
        assert.equal(story.resolution.resolved, true, `the ${universe} process reads as resolved`);
        assert.equal(story.resolution.orders.length, 1);
        assert.equal(story.resolution.orders[0].sellerPayout, String(3n * payment));
        assert.equal(story.resolution.orders[0].lockedBuyerBond, String(2n * payment));
    }
    const attested = corpus.attestations.find((a) => a.processId === BATCH_PROCESS);
    assert.equal(attested.universe, "batch", "the batched attestation is tagged by its emitter");
});

test("wallet-record lists the seller's orders on both paths", async () => {
    const corpus = await syncCorpus({ rpcUrl, deploymentRecord: RECORD, recoverSubstance: false, gateways: [] });
    const seller = walletRecordAnswer(corpus, SELLER);
    assert.deepEqual(new Set(seller.ordersAsSeller.map((o) => o.orderHash)), new Set([DIRECT_ORDER, BATCH_ORDER]));
    const buyer = walletRecordAnswer(corpus, BUYER);
    assert.equal(buyer.processesAsRootBuyer.length, 2, "the buyer's two processes, one on each path");
});

test("a record with no batch verifier reads the direct path alone: the batched trade is absent, never misread", async () => {
    const { batchVerifier: _omitted, ...directOnly } = RECORD;
    const corpus = await syncCorpus({ rpcUrl, deploymentRecord: directOnly, recoverSubstance: false, gateways: [] });
    assert.equal(corpusStatus(corpus).orderCommitted, 1);
    assert.equal(tradeStory(corpus, BATCH_PROCESS).found, false);
});

test("the corroboration of endpoints covers the batch verifier when the record names it", async () => {
    const report = await corroborateEndpoints({
        endpoints: [rpcUrl, rpcUrl],
        addresses: { core: CORE, attestationCoordinator: COORDINATOR, batchVerifier: VERIFIER },
        fromBlock: 0n,
        toBlock: LATEST,
    });
    assert.deepEqual(Object.keys(report.perContract), ["core", "attestationCoordinator", "batchVerifier"]);
    assert.equal(report.perContract.batchVerifier.verdict, "agree");
    assert.equal(report.perContract.batchVerifier.unionCount, 4, "the verifier's commit, attestation and two resolution logs");
});
