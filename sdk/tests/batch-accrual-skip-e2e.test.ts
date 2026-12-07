/**
 * E2E: a batch whose call to the counter is refused whole, then a later batch
 * that counts the same use.
 *
 * The relay reads the open period from `UsageCounter.currentPeriod()` when it
 * assembles a batch. A batch assembled in period 0 that lands after period 0
 * ends is refused by the counter (`PeriodMismatch`); the verifier catches the
 * refusal, lands the batch's tokens and emits `BatchAccrualSkipped`. The use
 * stays uncounted, `fetchSkippedBatchUses` reads its claim back from the
 * verifier's logs, and the claim sent again rides a later batch that the
 * counter counts in period 1. Every fact is read from the chain.
 *
 * A second case withdraws a process design's stake from the real list of
 * keys before the claim of a process that names it. The relay keeps the claim
 * that attributes the process, and the counter writes the attribution and
 * counts nothing; the same claim sent again attributes nothing, and the relay
 * drops it on the list's own answer.
 *
 * A third case lands a batch after the last period closed: the counter
 * refuses with `AccrualClosed`, and the SDK reads that reason from the
 * verifier's log.
 *
 * The test moves the chain's clock and holds a transaction in the mempool, so
 * it runs on an Anvil of its own, started here, never on a shared chain.
 *
 * Requires:
 *   - the `anvil` binary on the PATH
 *   - the sequencer binary at prover/target/release/sequencer
 *   - the contracts built into out/ (`forge build`)
 *
 * A missing prerequisite fails the file at collection, with the prerequisite
 * named. `npm test` does not select this file; `npm run test:chain` does.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
    createPublicClient,
    createTestClient,
    createWalletClient,
    decodeErrorResult,
    hashTypedData,
    http,
    keccak256,
    parseAbi,
    stringToHex,
    type Address,
    type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
    BATCH_VERIFIER_ABI,
    KEY_REGISTRY_ABI,
    PROCESS_DESIGN_KIND,
    USAGE_COUNTER_ABI,
    buildCommitment,
    buildDomain,
    buildUsageClaim,
    calculateBonds,
    computeCheckoutHash,
    computeDeadline,
    fetchSkippedBatchUses,
    fetchUsageClaimContext,
    readChainTimestamp,
    type Agreement,
} from "../src/index.js";
import { SequencerClient } from "../src/agent/sequencer.js";
import { RESOLVE_PROCESS_TYPES } from "../src/commitments.js";

import {
    MOCK_ERC20_ABI,
    attachLogs,
    deployBatchStack,
    loadSpecJson,
    requireAnvilBinary,
    requireSequencerBinary,
    startSequencer,
    stopSequencer,
    waitForBatchCount,
    waitForSequencer,
} from "./batchHarness.js";

requireAnvilBinary();
requireSequencerBinary();

/** This file's own chain and relay. */
const ANVIL_PORT = 18555;
const RPC_URL = `http://127.0.0.1:${ANVIL_PORT}`;
const SEQUENCER_PORT = 13021;
const SEQUENCER_URL = `http://127.0.0.1:${SEQUENCER_PORT}`;
const STATE_PATH = path.join(os.tmpdir(), `sequencer-state-accrual-skip-${process.pid}.json`);

// anvil[5], anvil[6], anvil[7]: the deployer (then the relay's key), the
// buyer and the seller.
const DEPLOYER_KEY = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" as Hex;
const BUYER_KEY = "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e" as Hex;
const SELLER_KEY = "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356" as Hex;
const deployerAccount = privateKeyToAccount(DEPLOYER_KEY);
const buyerAccount = privateKeyToAccount(BUYER_KEY);
const sellerAccount = privateKeyToAccount(SELLER_KEY);

const CLAUSE_DATA = `{"modality":"delivery"}`;
const PAYMENT = 100n * 10n ** 18n;

/** Every period's length: period 0 ends this long after the counter's deployment. */
const PERIOD_LENGTH = 2n * 3600n;

/** The process design the process instantiates, registered by the harness,
 *  and the registered agreement its provenance leaf names beside it. */
const PROCESS_DESIGN = keccak256(stringToHex("accrual-skip-process-design"));
const AGREEMENT_HASH = keccak256(stringToHex("accrual-skip-agreement"));

async function waitForRpc(url: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", method: "eth_chainId", params: [], id: 1 }),
                signal: AbortSignal.timeout(1000),
            });
            if (res.ok) return true;
        } catch {
            // not up yet
        }
        await new Promise((r) => setTimeout(r, 200));
    }
    return false;
}

describe("Batch E2E: a skipped accrual, then a later batch counts the use", () => {
    const transport = http(RPC_URL);
    const publicClient = createPublicClient({ chain: foundry, transport });
    const testClient = createTestClient({ chain: foundry, transport, mode: "anvil" });
    const deployerWallet = createWalletClient({ chain: foundry, transport, account: deployerAccount });
    const buyerWallet = createWalletClient({ chain: foundry, transport, account: buyerAccount });
    const sellerWallet = createWalletClient({ chain: foundry, transport, account: sellerAccount });

    let anvil: ChildProcess | null = null;
    let relayProcess: ChildProcess | null = null;
    let relayClient: SequencerClient;
    let tokenAddress: Address;
    let batchVerifierAddress: Address;
    let usageCounterAddress: Address;
    let keyRegistryAddress: Address;

    const specJson = loadSpecJson("figaro-modalities");
    const clauseKey = keccak256(stringToHex(specJson));
    // The first order's agreement: the clause and the provenance leaf naming
    // the process design.
    const agreement: Agreement = {
        version: "a1",
        buyer: buyerAccount.address,
        seller: sellerAccount.address,
        clauses: [{ clause: clauseKey, data: JSON.parse(CLAUSE_DATA) }],
        provenance: { agreementHash: AGREEMENT_HASH, processDesignHash: PROCESS_DESIGN },
    };
    const checkoutHash = computeCheckoutHash(agreement);
    const bonds = calculateBonds(PAYMENT, PAYMENT);

    beforeAll(async () => {
        anvil = spawn("anvil", ["--port", String(ANVIL_PORT), "--silent"], { stdio: "ignore" });
        if (!(await waitForRpc(RPC_URL, 30_000))) throw new Error(`anvil did not start on ${RPC_URL}`);

        const stack = await deployBatchStack(publicClient, deployerWallet, PROCESS_DESIGN, PERIOD_LENGTH);
        tokenAddress = stack.tokenAddress;
        batchVerifierAddress = stack.batchVerifierAddress;
        usageCounterAddress = stack.usageCounterAddress;
        keyRegistryAddress = stack.registries.processDesigns;

        // The counter counts a seller only while it holds a live member stake.
        await sellerWallet
            .writeContract({
                address: stack.membersAddress,
                abi: parseAbi(["function register(string metadataURI) payable"]),
                functionName: "register",
                args: ["ipfs://accrual-skip-seller"],
            })
            .then((hash) => publicClient.waitForTransactionReceipt({ hash }));
        for (const [account, wallet, amount] of [
            [buyerAccount, buyerWallet, bonds.buyerBond],
            [sellerAccount, sellerWallet, bonds.sellerBond],
        ] as const) {
            await deployerWallet
                .writeContract({ address: tokenAddress, abi: MOCK_ERC20_ABI, functionName: "mint", args: [account.address, amount] })
                .then((hash) => publicClient.waitForTransactionReceipt({ hash }));
            await wallet
                .writeContract({ address: tokenAddress, abi: MOCK_ERC20_ABI, functionName: "approve", args: [batchVerifierAddress, amount] })
                .then((hash) => publicClient.waitForTransactionReceipt({ hash }));
        }

        relayProcess = startSequencer(
            {
                batchVerifierAddress,
                usageCounterAddress,
                registries: stack.registries,
                privateKey: DEPLOYER_KEY,
                port: SEQUENCER_PORT,
                statePath: STATE_PATH,
            },
            { RPC_URL },
        );
        attachLogs(relayProcess);
        relayClient = new SequencerClient({ url: SEQUENCER_URL });
        await waitForSequencer(SEQUENCER_URL, 10 * 60_000);
    }, 20 * 60_000);

    /** Wait until the relay's batch transaction sits in the mempool. */
    async function waitForQueuedBatch(): Promise<void> {
        const relayAddress = deployerAccount.address.toLowerCase();
        const batchQueued = async () => {
            const pool = await testClient.getTxpoolContent();
            const fromRelay = Object.entries(pool.pending).find(([from]) => from.toLowerCase() === relayAddress)?.[1] ?? {};
            return Object.values(fromRelay).some((tx) => tx.to?.toLowerCase() === batchVerifierAddress.toLowerCase());
        };
        const queuedBy = Date.now() + 5 * 60_000;
        while (!(await batchQueued())) {
            if (Date.now() > queuedBy) throw new Error("the relay sent no batch transaction within five minutes");
            await new Promise((r) => setTimeout(r, 500));
        }
    }

    /** Give the buyer and the seller the bonds of one more process of one order. */
    async function fundOneMoreProcess(): Promise<void> {
        for (const [account, wallet, amount] of [
            [buyerAccount, buyerWallet, bonds.buyerBond],
            [sellerAccount, sellerWallet, bonds.sellerBond],
        ] as const) {
            await deployerWallet
                .writeContract({ address: tokenAddress, abi: MOCK_ERC20_ABI, functionName: "mint", args: [account.address, amount] })
                .then((hash) => publicClient.waitForTransactionReceipt({ hash }));
            await wallet
                .writeContract({ address: tokenAddress, abi: MOCK_ERC20_ABI, functionName: "approve", args: [batchVerifierAddress, amount] })
                .then((hash) => publicClient.waitForTransactionReceipt({ hash }));
        }
    }

    /** Commit one process of one order through the relay and wait for its
     *  batch; `signResolve` signs its closing. */
    async function commitOneProcess(terms: Agreement, salt: bigint, batch: number) {
        const domain = buildDomain(31337, batchVerifierAddress);
        const { commitment, typedData } = buildCommitment(
            {
                processId: `0x${"00".repeat(32)}` as Hex,
                buyer: buyerAccount.address,
                seller: sellerAccount.address,
                token: tokenAddress,
                payment: PAYMENT,
                runningTotal: PAYMENT,
                checkoutHash: computeCheckoutHash(terms),
                salt,
                commitDeadline: computeDeadline(await readChainTimestamp(publicClient)),
            },
            domain,
        );
        await relayClient.submitCommit(commitment, await buyerWallet.signTypedData(typedData), await sellerWallet.signTypedData(typedData));
        await waitForBatchCount(relayClient, batch, 5 * 60_000);
        const processId = hashTypedData(typedData) as Hex;
        const submitResolve = async () => relayClient.submitResolve(
            processId,
            commitment.runningTotal,
            [commitment],
            await buyerWallet.signTypedData({
                domain,
                types: RESOLVE_PROCESS_TYPES,
                primaryType: "ResolveProcess",
                message: { processId, runningTotal: commitment.runningTotal },
            }),
        );
        return { commitment, processId, submitResolve };
    }
    const batchCount = async () => Number(await publicClient.readContract({ address: batchVerifierAddress, abi: BATCH_VERIFIER_ABI, functionName: "batchCount" }));

    afterAll(async () => {
        if (relayProcess) await stopSequencer(relayProcess);
        if (anvil && anvil.exitCode === null) anvil.kill("SIGTERM");
        for (const suffix of ["", ".tmp", ".next.jsonl", ".next.jsonl.tmp"]) {
            fs.rmSync(STATE_PATH + suffix, { force: true });
        }
    });

    it("a use left uncounted by a batch that crossed a period's end is counted by a later batch", async () => {

        // ── Batch 1: the commit ────────────────────────────────────────────
        const { commitment, processId, submitResolve } = await commitOneProcess(agreement, 7n, 1);

        // ── Batch 2: the resolve and its usage claim, assembled in period 0 ──
        // The chain's clock is moved to ten minutes before period 0 ends, and
        // the chain stops mining, so the relay's batch transaction waits in the mempool.
        const period0End = (await publicClient.readContract({
            address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "periodEnd", args: [0],
        })) as bigint;
        const assembleAt = period0End - 600n;
        expect(await readChainTimestamp(publicClient)).toBeLessThan(assembleAt);
        await testClient.setNextBlockTimestamp({ timestamp: assembleAt });
        await testClient.mine({ blocks: 1 });
        expect(await publicClient.readContract({
            address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "currentPeriod",
        })).toBe(0);
        await testClient.setAutomine(false);

        // The process's first order names its process design.
        const claim = buildUsageClaim(commitment, agreement, await fetchUsageClaimContext(publicClient, usageCounterAddress));
        expect(claim.provenance?.process_design_hash).toBe(PROCESS_DESIGN);
        await submitResolve();
        expect((await relayClient.submitUsageClaim(claim)).pending).toBe(1);

        // The batch transaction reaches the mempool; it is mined one second after period
        // 0 ends, so the counter, asked for period 0, refuses the call whole.
        await waitForQueuedBatch();
        await testClient.setNextBlockTimestamp({ timestamp: period0End + 1n });
        await testClient.mine({ blocks: 1 });
        await testClient.setAutomine(true);
        await waitForBatchCount(relayClient, 2, 5 * 60_000);

        // The tokens moved: the resolve paid out although no use was counted.
        expect(await publicClient.readContract({
            address: tokenAddress, abi: MOCK_ERC20_ABI, functionName: "balanceOf", args: [sellerAccount.address],
        })).toBe(3n * PAYMENT);
        const accrual = async (period: number) => (await publicClient.readContract({
            address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "tallyOf",
            args: [PROCESS_DESIGN, period],
        })) as bigint;
        expect(await accrual(0), "batch 2 counted nothing in period 0").toBe(0n);
        expect(await accrual(1), "nor in period 1").toBe(0n);

        // The skip, read from the verifier's logs alone: batch 2, its period,
        // and the claim it carried, whole.
        const skipped = await fetchSkippedBatchUses(publicClient, batchVerifierAddress, { fromBlock: 0n, toBlock: "latest" });
        expect(skipped).toHaveLength(1);
        expect(skipped[0].batchId).toBe(2n);
        expect(skipped[0].carried.period).toBe(0);
        // The reason is the counter's own revert data, carried through the
        // verifier's `BatchAccrualSkipped` and the SDK's reader byte for
        // byte: `PeriodMismatch(open, claimed)`, with period 1 open and the
        // batch's claims made for period 0. A caller decides from it whether
        // sending again can work.
        expect(decodeErrorResult({ abi: USAGE_COUNTER_ABI, data: skipped[0].reason })).toMatchObject({
            errorName: "PeriodMismatch",
            args: [1, 0],
        });
        expect(skipped[0].carried.claims).toHaveLength(1);
        expect(skipped[0].carried.claims[0].provenance?.process_design_hash).toBe(PROCESS_DESIGN);
        expect(skipped[0].carried.uses.map((u) => [u.processDesignHash, u.processId.toLowerCase()])).toEqual([[PROCESS_DESIGN, processId.toLowerCase()]]);

        // ── Batch 3: the claim sent again, without the agreement ────────────
        expect(await publicClient.readContract({
            address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "currentPeriod",
        })).toBe(1);
        expect((await relayClient.submitUsageClaim(skipped[0].carried.claims[0])).pending).toBe(1);
        await waitForBatchCount(relayClient, 3, 5 * 60_000);

        // THE CHAIN FACT: the counter's own storage holds the use in period 1.
        expect(await accrual(1), "one count: the one seller of the one resolved process").toBe(1n);
        expect(await accrual(0), "period 0 stays as it closed").toBe(0n);
        // Batch 3 counted, so the skip stays the only one.
        expect(await fetchSkippedBatchUses(publicClient, batchVerifierAddress, { fromBlock: 0n, toBlock: "latest" })).toHaveLength(1);
        expect(await publicClient.readContract({
            address: batchVerifierAddress, abi: BATCH_VERIFIER_ABI, functionName: "batchCount",
        })).toBe(3n);
    }, 20 * 60_000);

    it("a claim under a process design whose stake was withdrawn attributes its process and counts nothing; sent again, the relay drops it", async () => {
        // A process design of the buyer's own, so its withdrawal is the
        // buyer's transaction and never the relay's.
        const design = keccak256(stringToHex("accrual-skip-withdrawn-design"));
        await buyerWallet
            .writeContract({ address: keyRegistryAddress, abi: KEY_REGISTRY_ABI, functionName: "register", args: [PROCESS_DESIGN_KIND, design, "ipfs://withdrawn-design"] })
            .then((hash) => publicClient.waitForTransactionReceipt({ hash }));
        const named: Agreement = { ...agreement, provenance: { agreementHash: AGREEMENT_HASH, processDesignHash: design } };

        await fundOneMoreProcess();
        const landed = await batchCount();

        // ── The commit, then the resolve with no claim ─────────────────────
        const { commitment, processId, submitResolve } = await commitOneProcess(named, 8n, landed + 1);
        await submitResolve();
        await waitForBatchCount(relayClient, landed + 2, 5 * 60_000);

        // ── The stake is withdrawn: the list of keys itself now says so ────
        await buyerWallet
            .writeContract({ address: keyRegistryAddress, abi: KEY_REGISTRY_ABI, functionName: "withdrawDeposit", args: [PROCESS_DESIGN_KIND, design] })
            .then((hash) => publicClient.waitForTransactionReceipt({ hash }));
        const standing = await publicClient.readContract({ address: keyRegistryAddress, abi: KEY_REGISTRY_ABI, functionName: "standing", args: [PROCESS_DESIGN_KIND, design] });
        expect(standing[0].toLowerCase()).toBe(buyerAccount.address.toLowerCase());
        expect(standing[2], "the stake is withdrawn").toBe(true);

        // ── The claim that attributes the process rides a batch ────────────
        const claim = buildUsageClaim(commitment, named, await fetchUsageClaimContext(publicClient, usageCounterAddress));
        expect(claim.provenance?.process_design_hash).toBe(design);
        expect((await relayClient.submitUsageClaim(claim)).pending).toBe(1);
        await waitForBatchCount(relayClient, landed + 3, 5 * 60_000);

        // The counter wrote the attribution and counted nothing: no seller,
        // no tally in any period, and no skip of the batch's uses as a whole.
        const use = await publicClient.readContract({ address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "processUse", args: [processId] });
        expect(use[0]).toBe(design);
        expect(use[1], "the process is not counted").toBe(false);
        const counted = () => publicClient.readContract({ address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "sellerCounted", args: [processId, sellerAccount.address] });
        const tally = async () => (await Promise.all([0, 1].map((period) => publicClient.readContract({
            address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "tallyOf", args: [design, period],
        })))) as bigint[];
        expect(await counted()).toBe(false);
        expect(await tally()).toEqual([0n, 0n]);
        expect(await fetchSkippedBatchUses(publicClient, batchVerifierAddress, { fromBlock: 0n, toBlock: "latest" })).toHaveLength(1);

        // ── The same claim again attributes nothing: the relay drops it ────
        const before = await relayClient.status();
        await relayClient.submitUsageClaim(claim).catch(() => undefined);
        const droppedBy = Date.now() + 5 * 60_000;
        let after = await relayClient.status();
        while ((after.dropped_usage_claims ?? 0) <= (before.dropped_usage_claims ?? 0)) {
            if (Date.now() > droppedBy) throw new Error("the relay dropped no usage claim within five minutes");
            await new Promise((r) => setTimeout(r, 500));
            after = await relayClient.status();
        }
        expect(after.last_dropped_claim_error).toContain("the process design is not live in the list of keys");
        expect(after.pending_usage_claims).toBe(0);
        expect(await batchCount()).toBe(landed + 3);
        expect(await counted()).toBe(false);
        expect(await tally()).toEqual([0n, 0n]);
    }, 20 * 60_000);

    // Last in the file: it moves the chain's clock past the last period.
    it("a batch that lands after the last period closed is skipped for good, and the SDK reads the counter's own reason", async () => {
        await fundOneMoreProcess();
        const landed = await batchCount();
        const { commitment, processId, submitResolve } = await commitOneProcess(agreement, 9n, landed + 1);

        // The clock goes to ten minutes before the last period ends, and the
        // chain stops mining, so the relay assembles in the last open period.
        const last = Number(await publicClient.readContract({ address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "PERIOD_COUNT" })) - 1;
        const lastEnd = (await publicClient.readContract({
            address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "periodEnd", args: [last],
        })) as bigint;
        await testClient.setNextBlockTimestamp({ timestamp: lastEnd - 600n });
        await testClient.mine({ blocks: 1 });
        expect(await publicClient.readContract({ address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "currentPeriod" })).toBe(last);
        await testClient.setAutomine(false);

        const claim = buildUsageClaim(commitment, agreement, await fetchUsageClaimContext(publicClient, usageCounterAddress));
        await submitResolve();
        expect((await relayClient.submitUsageClaim(claim)).pending).toBe(1);
        await waitForQueuedBatch();
        await testClient.setNextBlockTimestamp({ timestamp: lastEnd + 1n });
        await testClient.mine({ blocks: 1 });
        await testClient.setAutomine(true);
        await waitForBatchCount(relayClient, landed + 2, 5 * 60_000);

        // The tokens moved and nothing was counted.
        expect(await publicClient.readContract({ address: usageCounterAddress, abi: USAGE_COUNTER_ABI, functionName: "sellerCounted", args: [processId, sellerAccount.address] })).toBe(false);
        const skipped = await fetchSkippedBatchUses(publicClient, batchVerifierAddress, { fromBlock: 0n, toBlock: "latest" });
        expect(skipped).toHaveLength(2);
        expect(skipped[1].batchId).toBe(BigInt(landed + 2));
        expect(skipped[1].carried.period).toBe(last);
        expect(skipped[1].carried.uses.map((u) => u.processId.toLowerCase())).toEqual([processId.toLowerCase()]);
        // The counter's own revert data: no period will open again.
        expect(decodeErrorResult({ abi: USAGE_COUNTER_ABI, data: skipped[1].reason }).errorName).toBe("AccrualClosed");
    }, 20 * 60_000);
});
