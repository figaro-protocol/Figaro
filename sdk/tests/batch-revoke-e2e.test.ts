/**
 * E2E integration test: what fails while a batch is in flight. The relay's
 * deterministic-revert arm first:
 *
 * A seller whose bond passed the relay's funding check revokes its allowance
 * while the batch is being proved. The batch's settleBatch is refused by the
 * chain (the bond pull reverts), and the relay re-reads funding at the latest
 * block: the revoker's operation alone is dead-lettered, the others re-queue,
 * and the next batch lands without the revoker.
 *
 * The arm is `batch_loop::tick`'s `Err(e) if e.deterministic` branch
 * (prover/sequencer/src/batch_loop.rs, after `submitter::submit_batch`); the
 * classification is `is_deterministic_send_error` (a send-path "execution
 * reverted") in prover/sequencer/src/submitter.rs; the counter and the reason
 * are `FailureLog` on GET /status (prover/sequencer/src/api.rs).
 *
 * Requires what `batch-e2e.test.ts` requires (Anvil at :8545, the release
 * sequencer binary) and fails at collection when one is missing. Every
 * wallet is a fresh key funded with gas ETH by `anvil_setBalance`, so this
 * file shares the chain without
 * touching any other suite's wallets or nonces, and runs beside
 * `batch-e2e.test.ts` without racing its deployer-nonce prediction.
 *
 * Flow:
 *   1. Deploy the stack (batchHarness), fund one buyer and two sellers
 *   2. Start the relay; submit two commits (buyer × seller A, buyer × seller B)
 *   3. When the relay forms the two-commit batch (its funding check is
 *      behind it, the proof is not yet sent), seller B revokes its allowance
 *   4. Assert from the chain: one batch landed, carrying seller A's commit
 *      alone; seller B's bond never moved
 *   5. Assert from /status: dead_lettered_ops rose by exactly one, the last
 *      error names seller B's revocation; nothing is left pending
 *
 * Then the order fee (docs/DESIGN_DECISIONS.md § 62): the founder refuses its
 * share after the relay has sent a batch and before it is mined. The
 * transaction that carries the shares and `settleBatch` reverts whole, so no
 * order of the batch is committed and nothing is paid.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import {
    createPublicClient,
    createTestClient,
    createWalletClient,
    encodeFunctionData,
    http,
    keccak256,
    parseEther,
    type Address,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { word } from "./hex.js";
import type { ChildProcess } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";

import {
    BATCH_VERIFIER_ABI,
    CORE_ABI,
    batchOrderCost,
    calculateBonds,
    computeOrderHash,
} from "../src/index.js";
import { SequencerClient, batchPayment } from "../src/agent/sequencer.js";
import {
    ANVIL_URL,
    attachLogs,
    deployBatchStack,
    fundBonds,
    grantAllowance,
    installAccountCode,
    MOCK_ERC20_ABI,
    ORDER_FEE_DAO,
    ORDER_FEE_FOUNDER,
    removeRelayState,
    signRootOrder,
    tokenBalances,
    verifierState,
    requireAnvil,
    requireSequencerBinary,
    startSequencer,
    stopSequencer,
    waitForSequencer,
    type RelayConfig,
} from "./batchHarness.js";
import { CHAIN_ID } from "./parties.js";

await requireAnvil();
requireSequencerBinary();

// batch-e2e.test.ts holds 13001-13003.
const SEQUENCER_PORT = 13011;
const SEQUENCER_URL = `http://127.0.0.1:${SEQUENCER_PORT}`;
const STATE_PATH = path.join(os.tmpdir(), `sequencer-state-revoke-e2e-${process.pid}.json`);

// Fresh wallets per run: no anvil index is shared with another suite.
const relayKey = generatePrivateKey();
const deployerAccount = privateKeyToAccount(generatePrivateKey());
const buyerAccount = privateKeyToAccount(generatePrivateKey());
const sellerAAccount = privateKeyToAccount(generatePrivateKey());
const sellerBAccount = privateKeyToAccount(generatePrivateKey());

/** The relay's tracing line for a formed batch, after every formation filter. */
const ASSEMBLING = /Assembling batch.*?ops\W*=\W*(\d+)/;
// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

describe("Batch E2E: what fails while a batch is in flight", () => {
    const transport = http(ANVIL_URL);
    const publicClient = createPublicClient({ chain: foundry, transport });
    const testClient = createTestClient({ chain: foundry, transport, mode: "anvil" });
    const wallet = (account: ReturnType<typeof privateKeyToAccount>) =>
        createWalletClient({ chain: foundry, transport, account });
    const deployerWallet = wallet(deployerAccount);
    const buyerWallet = wallet(buyerAccount);
    const sellerAWallet = wallet(sellerAAccount);
    const sellerBWallet = wallet(sellerBAccount);

    const PAYMENT = 100n * 10n ** 18n;
    const bonds = calculateBonds(PAYMENT, PAYMENT);

    let tokenAddress: Address;
    let batchVerifierAddress: Address;
    let relay: RelayConfig;
    let sequencerProcess: ChildProcess | null = null;
    const sequencerClient = new SequencerClient({ url: SEQUENCER_URL });

    beforeAll(async () => {
        for (const who of [
            privateKeyToAccount(relayKey).address,
            deployerAccount.address,
            buyerAccount.address,
            sellerAAccount.address,
            sellerBAccount.address,
        ]) {
            await testClient.setBalance({ address: who, value: parseEther("100") });
        }

        const stack = await deployBatchStack(publicClient, deployerWallet);
        tokenAddress = stack.tokenAddress;
        batchVerifierAddress = stack.batchVerifierAddress;

        // One buyer funds both commits; each seller funds its own.
        const fund: [ReturnType<typeof wallet>, bigint][] = [
            [buyerWallet, 2n * bonds.buyerBond],
            [sellerAWallet, bonds.sellerBond],
            [sellerBWallet, bonds.sellerBond],
        ];
        await fundBonds(publicClient, deployerWallet, tokenAddress, batchVerifierAddress, fund);

        // The buyer sends both orders and pays for both, from one allowance.
        await installAccountCode(publicClient, wallet(privateKeyToAccount(relayKey)), buyerWallet);

        relay = {
            batchVerifierAddress,
            keyRegistryAddress: stack.keyRegistryAddress,
            privateKey: relayKey,
            port: SEQUENCER_PORT,
            statePath: STATE_PATH,
        };
    }, 20 * 60_000);

    afterAll(async () => {
        if (sequencerProcess) {
            await stopSequencer(sequencerProcess);
            sequencerProcess = null;
        }
        removeRelayState(STATE_PATH);
    });

    it("the revoker's commit dead-letters alone; the other lands in the next batch", async () => {
        // ── 1. The revocation, signed ahead ─────────────────────
        // Sent the moment the relay forms the batch, so it lands inside the
        // proving window: after the formation funding check, before the send.
        const revokeRequest = await sellerBWallet.prepareTransactionRequest({
            to: tokenAddress,
            data: encodeFunctionData({
                abi: MOCK_ERC20_ABI,
                functionName: "approve",
                args: [batchVerifierAddress, 0n],
            }),
            gas: 100_000n,
        });
        const signedRevoke = await sellerBWallet.signTransaction(revokeRequest);

        // ── 2. Start the relay; arm the trigger on its formation line ──
        // A long interval keeps both commits inside one batch window.
        sequencerProcess = startSequencer(relay, {
            BATCH_INTERVAL_SECS: "6",
            NO_COLOR: "1",
        });
        attachLogs(sequencerProcess);
        const formations: number[] = [];
        const firstFormation = new Promise<number>((resolve) => {
            let buffered = "";
            sequencerProcess!.stdout!.on("data", (chunk: Buffer) => {
                buffered += stripAnsi(chunk.toString());
                let nl: number;
                while ((nl = buffered.indexOf("\n")) >= 0) {
                    const line = buffered.slice(0, nl);
                    buffered = buffered.slice(nl + 1);
                    const m = ASSEMBLING.exec(line);
                    if (!m) continue;
                    formations.push(Number(m[1]));
                    if (formations.length === 1) resolve(Number(m[1]));
                }
            });
        });
        await waitForSequencer(SEQUENCER_URL, 10 * 60_000);
        const before = await sequencerClient.status();
        const deadBefore = before.dead_lettered_ops ?? 0;
        expect(before.batches_settled).toBe(0);

        // ── 3. Two commits: buyer × seller A, buyer × seller B ──
        const quote = await sequencerClient.quote();
        const allowance = await grantAllowance(publicClient, buyerWallet, quote.operator, 2n * batchOrderCost(quote, true).allowance);
        const commitWith = async (seller: typeof sellerAWallet, salt: bigint) => {
            const { commitment, buyerSig, sellerSig } = await signRootOrder(publicClient, buyerWallet, seller, {
                verifier: batchVerifierAddress, token: tokenAddress, payment: PAYMENT, checkoutHash: keccak256(word(salt)), salt,
            });
            const submitted = await sequencerClient.submitCommit(commitment, buyerSig, sellerSig, batchPayment(undefined, allowance));
            expect(typeof submitted.id).toBe("number");
            return computeOrderHash(commitment, CHAIN_ID, batchVerifierAddress);
        };
        const [orderA, orderB] = await Promise.all([
            commitWith(sellerAWallet, 1n),
            commitWith(sellerBWallet, 2n),
        ]);

        // ── 4. The formation: both commits funded; seller B revokes ──
        const formedOps = await Promise.race([
            firstFormation,
            new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error("the relay formed no batch within 60s")), 60_000),
            ),
        ]);
        const revokeHash = await publicClient.sendRawTransaction({ serializedTransaction: signedRevoke });
        expect(formedOps, "both commits passed the formation funding check together").toBe(2);
        const revokeReceipt = await publicClient.waitForTransactionReceipt({ hash: revokeHash });
        expect(revokeReceipt.status).toBe("success");
        expect(
            await publicClient.readContract({
                address: tokenAddress,
                abi: MOCK_ERC20_ABI,
                functionName: "allowance",
                args: [sellerBAccount.address, batchVerifierAddress],
            }),
        ).toBe(0n);

        // ── 5. Wait: one batch settled AND one op dead-lettered ──
        const deadline = Date.now() + 3 * 60_000;
        let status = await sequencerClient.status();
        while (
            Date.now() < deadline &&
            !(status.batches_settled >= 1 && (status.dead_lettered_ops ?? 0) > deadBefore)
        ) {
            await new Promise((r) => setTimeout(r, 500));
            status = await sequencerClient.status();
        }
        console.log(`[revoke] status: ${JSON.stringify(status)}; formations: ${formations.join(",")}`);

        // ── 6. CHAIN FACTS ──────────────────────────────────────
        // One batch landed: the refused one was never mined (the node's
        // simulation refused the send), the re-formed one carries seller A.
        expect(
            (await verifierState(publicClient, batchVerifierAddress)).batchCount,
            "exactly one batch reached the verifier",
        ).toBe(1n);
        const settled = await publicClient.getContractEvents({
            address: batchVerifierAddress,
            abi: BATCH_VERIFIER_ABI,
            eventName: "BatchSettled",
            fromBlock: 0n,
        });
        expect(settled).toHaveLength(1);
        expect(
            settled[0].blockNumber > revokeReceipt.blockNumber,
            "the batch that landed is the one formed after the revocation",
        ).toBe(true);

        const [buyerBal, sellerABal, sellerBBal, verifierBal] = await tokenBalances(
            publicClient, tokenAddress, buyerAccount.address, sellerAAccount.address, sellerBAccount.address, batchVerifierAddress,
        );
        expect(sellerABal, "seller A's bond was pulled").toBe(0n);
        expect(sellerBBal, "seller B's bond never moved").toBe(bonds.sellerBond);
        expect(buyerBal, "the buyer bonded the one commit that landed").toBe(bonds.buyerBond);
        expect(verifierBal).toBe(bonds.buyerBond + bonds.sellerBond);

        // ── 7. What the chain carries ─────────────────────────────
        const committedA = await publicClient.getContractEvents({
            address: batchVerifierAddress, abi: CORE_ABI, eventName: "OrderCommitted",
            args: { orderHash: orderA }, fromBlock: 0n,
        });
        expect(committedA.map((l) => l.transactionHash), "seller A's order is in the batch that landed").toEqual([
            settled[0].transactionHash,
        ]);
        const committedB = await publicClient.getContractEvents({
            address: batchVerifierAddress, abi: CORE_ABI, eventName: "OrderCommitted",
            args: { orderHash: orderB }, fromBlock: 0n,
        });
        expect(committedB, "seller B's order is in no batch").toHaveLength(0);

        // ── 8. The relay's claim: /status ────────────────────────
        expect(status.batches_settled).toBe(1);
        expect(status.pending_ops).toBe(0);
        expect((status.dead_lettered_ops ?? 0) - deadBefore, "the revoker's op alone").toBe(1);
        const lastError = status.last_settle_error ?? "";
        expect(lastError).toContain("revoked after the funding check");
        expect(lastError.toLowerCase()).toContain(`seller ${sellerBAccount.address.toLowerCase()}`);
        expect(lastError).toContain("allows 0 to the verifier");
    }, 15 * 60_000);

    it("a batch whose fee shares fail does not land: no order of it is committed and nothing is paid", async () => {
        await fundBonds(publicClient, deployerWallet, tokenAddress, batchVerifierAddress, [
            [buyerWallet, bonds.buyerBond],
            [sellerAWallet, bonds.sellerBond],
        ]);
        const quote = await sequencerClient.quote();
        const allowance = await grantAllowance(publicClient, buyerWallet, quote.operator, batchOrderCost(quote, true).allowance, 1n);
        const { commitment, buyerSig, sellerSig } = await signRootOrder(publicClient, buyerWallet, sellerAWallet, {
            verifier: batchVerifierAddress, token: tokenAddress, payment: PAYMENT, checkoutHash: keccak256(word(3n)), salt: 3n,
        });
        const orderHash = computeOrderHash(commitment, CHAIN_ID, batchVerifierAddress);
        const chainFacts = async () => ({
            verifier: await verifierState(publicClient, batchVerifierAddress),
            tokens: await tokenBalances(publicClient, tokenAddress, buyerAccount.address, sellerAAccount.address, batchVerifierAddress),
            eth: await Promise.all([buyerAccount.address, ORDER_FEE_DAO, ORDER_FEE_FOUNDER].map((address) => publicClient.getBalance({ address }))),
        });
        const before = await chainFacts();

        // Nothing is mined until the test says so: the relay's transaction,
        // which the node accepted at its estimate, waits in the pool.
        await testClient.setAutomine(false);
        try {
            await sequencerClient.submitCommit(commitment, buyerSig, sellerSig, batchPayment(undefined, allowance));
            const sent = await vi.waitFor(async () => {
                const pending = await publicClient.getBlock({ blockTag: "pending", includeTransactions: true });
                const found = pending.transactions.find((tx) => tx.from.toLowerCase() === quote.operator.toLowerCase());
                expect(found, "the relay sent the batch").toBeDefined();
                return found!;
            }, { timeout: 3 * 60_000, interval: 500 });
            expect(sent.to?.toLowerCase(), "the batch goes through the operator's own account, which pays the shares")
                .toBe(quote.operator.toLowerCase());

            // The founder's account now refuses ETH: its share is the last of
            // the three, after the allowance is drawn and before settleBatch.
            await testClient.setCode({ address: ORDER_FEE_FOUNDER, bytecode: "0xfe" });
            await testClient.mine({ blocks: 1 });
            const receipt = await publicClient.waitForTransactionReceipt({ hash: sent.hash });
            // Stopped before it can plan the batch again, without the founder.
            await stopSequencer(sequencerProcess!);
            sequencerProcess = null;

            expect(receipt.status, "the batch transaction reverts").toBe("reverted");
            expect(
                await publicClient.getContractEvents({
                    address: batchVerifierAddress, abi: CORE_ABI, eventName: "OrderCommitted", args: { orderHash }, fromBlock: 0n,
                }),
                "no order of the batch is committed",
            ).toHaveLength(0);
            expect(await chainFacts(), "no bond is pulled, no allowance drawn, no share paid, the verifier's root unmoved")
                .toEqual(before);
        } finally {
            // A batch the relay sent again before it stopped is not left to be mined.
            await publicClient.request({ method: "anvil_dropAllTransactions" as never });
            await testClient.setCode({ address: ORDER_FEE_FOUNDER, bytecode: "0x" });
            await testClient.setAutomine(true);
        }
    }, 15 * 60_000);
});
