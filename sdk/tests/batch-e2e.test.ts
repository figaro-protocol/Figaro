/**
 * E2E integration test: SDK → Sequencer → FigaroBatchVerifier → on-chain.
 *
 * The cross-language lock for the proof apparatus: TypeScript signs the
 * ops and builds the attestation's witness (the clauseData hash and the
 * inclusion proof, as AttestationCoordinator takes them), the Rust sequencer
 * runs the mirror + guest and submits, and the Solidity verifier checks the
 * hashes. If any layer's bytes drift, this test fails.
 *
 * Requires:
 *   - Anvil running at http://127.0.0.1:8545 (or at ANVIL_URL)
 *   - Sequencer binary built at prover/target/release/sequencer
 *     (cargo build --release -p figaro-sequencer)
 *
 * A missing prerequisite fails the file at collection, with the prerequisite
 * named. `npm test` does not select this file; `npm run test:chain` does.
 *
 * Flow:
 *   1. Deploy MockERC20, MockSP1Verifier, FigaroCore, FigaroBatchVerifier
 *   2. Key figaro-modalities by the hash of its canonical spec without
 *      `block`; the attestation needs no registration
 *   3. Mint tokens, approve bonds to FigaroBatchVerifier
 *   4. Start sequencer as child process
 *   5. Submit Commit + AttestAsSeller (clauseDataHash and inclusion proof) via SequencerClient
 *   6. Wait for batch 1: bonds pulled, Attestation re-emitted
 *   6b. A relay holding no state refuses to start; a second relay starts
 *       on the state it rebuilds from the verifier's logs
 *       (REBUILD_FROM_CHAIN=1); the relay that built batch 1 restarts and
 *       resumes on its kept state
 *   7. Submit Resolve to the second relay; it settles batch 2
 *   8. Verify: final balances, state root advanced, batch count
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
    createPublicClient,
    createWalletClient,
    http,
    keccak256,
    hashTypedData,
    stringToHex,
    type Hex,
    type Address,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
    BATCH_VERIFIER_ABI,
    CORE_ABI,
    ERC20_ABI,
    buildCommitment,
    buildDomain,
    calculateBonds,
    computeOrderHash,
    buildSignedClauseInclusionProof,
    computeCheckoutHash,
    type Agreement,
    computeDeadline,
    readChainTimestamp,
    fetchAttestationRecords,
    fetchCoreEvents,
    fetchProcessesResolved,
    fetchRunningTotal,
    KEY_REGISTRY_ABI,
    PROCESS_DESIGN_KIND,
    batchOrderCost,
    orderFee,
    orderFeeShares,
} from "../src/index.js";
import { parseClauseSpec, encodeContentFromSpec } from "../src/clauses/index.js";
import { SequencerClient, batchAttestationTypedData, batchPayment } from "../src/agent/sequencer.js";
import { RESOLVE_PROCESS_TYPES } from "../src/commitments.js";
import { proveAndSettle } from "../src/relay/index.js";

import {
    ANVIL_URL,
    ORDER_FEE_DAO,
    ORDER_FEE_FOUNDER,
    REGISTRATION_DEPOSIT,
    attachLogs,
    computeGenesisRoot,
    deployBatchStack,
    fundBonds,
    grantAllowance,
    installAccountCode,
    loadSpecJson,
    operatorOf,
    removeRelayState,
    requireAnvil,
    requireSequencerBinary,
    sequencerBinaryPath,
    startSequencer,
    stopSequencer,
    tokenBalances,
    waitForBatchCount,
    waitForSequencer,
    type RelayConfig,
} from "./batchHarness.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";

// ── The chain and the relay binary, or the file fails ───────────────────────

await requireAnvil();
requireSequencerBinary();

const SEQUENCER_PORT = 13001; // Use a non-standard port to avoid conflicts

// ── Anvil pre-funded accounts ───────────────────────────────────────────────

// anvil[4], a deployer no other suite sends from: vitest runs the files
// concurrently, and two suites sending from one account race for its nonce.
// anvil[0] is `integration.test.ts`'s buyer.
const DEPLOYER_KEY =
    ANVIL_KEYS[4] as Hex;
const BUYER_KEY =
    ANVIL_KEYS[1] as Hex;
const SELLER_KEY =
    ANVIL_KEYS[2] as Hex;

const deployerAccount = privateKeyToAccount(DEPLOYER_KEY);
const buyerAccount = privateKeyToAccount(BUYER_KEY);
const sellerAccount = privateKeyToAccount(SELLER_KEY);

const CLAUSE_DATA = `{"modality":"delivery"}`;

/** The relay's state file for this run: the preimage of the verifier's root. */
const STATE_PATH = path.join(os.tmpdir(), `sequencer-state-e2e-${process.pid}.json`);
/** The second relay's state file: written by the relay itself from the state it rebuilds from the chain. */
const SECOND_STATE_PATH = path.join(os.tmpdir(), `sequencer-state-e2e-${process.pid}-second.json`);

// The batch-only typed data (an EIP-712 signature in place of msg.sender) is
// the SDK's own: RESOLVE_PROCESS_TYPES and batchAttestationTypedData.

// ── Test suite ──────────────────────────────────────────────────────────────

describe("Batch E2E: SDK → Sequencer → BatchVerifier", () => {
    const transport = http(ANVIL_URL);

    const publicClient = createPublicClient({ chain: foundry, transport });

    const deployerWallet = createWalletClient({
        chain: foundry,
        transport,
        account: deployerAccount,
    });
    const buyerWallet = createWalletClient({
        chain: foundry,
        transport,
        account: buyerAccount,
    });
    const sellerWallet = createWalletClient({
        chain: foundry,
        transport,
        account: sellerAccount,
    });

    // The designer of the process design the orders name: an account that
    // receives nothing but the fee's share, so its balance is what it was paid.
    const designerWallet = createWalletClient({
        chain: foundry,
        transport,
        account: privateKeyToAccount(generatePrivateKey()),
    });

    let tokenAddress: Address;
    let coreAddress: Address;
    let batchVerifierAddress: Address;
    let sequencerProcess: ChildProcess | null = null;
    /** The relay that takes over from the first and settles batch 2. */
    let secondProcess: ChildProcess | null = null;
    let sequencerClient: SequencerClient;
    let relay: RelayConfig;

    const PAYMENT = 100n * 10n ** 18n;
    const bonds = calculateBonds(PAYMENT, PAYMENT);

    const SEQUENCER_URL = `http://127.0.0.1:${SEQUENCER_PORT}`;

    // The clause, prepared once: exact spec bytes, clause key and content_ref
    // (canonical ABI encoding at stage 0); then the first order's agreement,
    // the clause and the provenance leaf naming the process design, whose
    // root is the order's checkoutHash.
    const specJson = loadSpecJson("figaro-modalities");
    const parsedSpec = (() => {
        const r = parseClauseSpec(JSON.parse(specJson));
        if (!r.ok) throw new Error(`spec parse failed: ${JSON.stringify(r.errors)}`);
        return r.spec;
    })();
    // The key is the hash of the canonical spec without `block`.
    const clauseKey = keccak256(stringToHex(specJson));
    const contentRef = keccak256(
        encodeContentFromSpec(parsedSpec, JSON.parse(CLAUSE_DATA), { stage: 0 }),
    );
    // The process design and the agreement the provenance leaf names.
    const PROCESS_DESIGN = keccak256(stringToHex("batch-e2e-process-design"));
    const agreement: Agreement = {
        version: "a1",
        buyer: buyerAccount.address,
        seller: sellerAccount.address,
        clauses: [{ clause: clauseKey, data: JSON.parse(CLAUSE_DATA) }],
        provenance: { agreementHash: keccak256(stringToHex("batch-e2e-agreement")), processDesignHash: PROCESS_DESIGN },
    };
    const checkoutHash = computeCheckoutHash(agreement);
    // The clause leaf's proof under that root: the attestation carries it.
    const clauseProof = buildSignedClauseInclusionProof(agreement, clauseKey).proof;

    beforeAll(async () => {
        // ── Deploy the stack ──

        const stack = await deployBatchStack(publicClient, deployerWallet);
        tokenAddress = stack.tokenAddress;
        coreAddress = stack.coreAddress;
        batchVerifierAddress = stack.batchVerifierAddress;
        // ── Mint tokens and approve to batch verifier ───────────

        await fundBonds(publicClient, deployerWallet, tokenAddress, batchVerifierAddress, [[buyerWallet, bonds.buyerBond], [sellerWallet, bonds.sellerBond]]);

        // ── The accounts the orders pay through ─────────────────
        // The operator draws the payments and lands the batch through its own
        // EIP-7702 code; the buyer, who sends the orders, grants the allowance.

        await installAccountCode(publicClient, deployerWallet, buyerWallet);
        await publicClient.waitForTransactionReceipt({
            hash: await deployerWallet.sendTransaction({ to: designerWallet.account.address, value: 2n * REGISTRATION_DEPOSIT }),
        });
        await publicClient.waitForTransactionReceipt({
            hash: await designerWallet.writeContract({
                address: stack.keyRegistryAddress,
                abi: KEY_REGISTRY_ABI,
                functionName: "register",
                args: [PROCESS_DESIGN_KIND, PROCESS_DESIGN, "ipfs://batch-e2e-process-design"],
                value: REGISTRATION_DEPOSIT,
            }),
        });

        // ── Start sequencer ─────────────────────────────────────

        relay = {
            batchVerifierAddress,
            keyRegistryAddress: stack.keyRegistryAddress,
            privateKey: DEPLOYER_KEY,
            port: SEQUENCER_PORT,
            // The relay's state, kept across the restart this test performs
            // between its two batches.
            statePath: STATE_PATH,
        };
        sequencerProcess = startSequencer(relay);

        attachLogs(sequencerProcess);

        sequencerClient = new SequencerClient({ url: SEQUENCER_URL });
        // The sequencer derives its guest fingerprint at startup (minutes on
        // a first run, cached per guest after); `--vkey` above paid it first.
        await waitForSequencer(SEQUENCER_URL, 10 * 60_000);
    }, 20 * 60_000);

    afterAll(async () => {
        if (sequencerProcess) {
            await stopSequencer(sequencerProcess);
            sequencerProcess = null;
        }
        if (secondProcess) {
            await stopSequencer(secondProcess);
            secondProcess = null;
        }
        removeRelayState(STATE_PATH, SECOND_STATE_PATH);
    });

    it("full batch lifecycle: commit + attest land in a batch, then resolve pays out", async () => {
        // ── 1. Build commitment ─────────────────────────────────
        // The first order of its process: its agreement carries the clause and
        // the provenance leaf, so the attestation proves the clause's leaf.

        const domain = buildDomain(31337, batchVerifierAddress);
        const { commitment, typedData } = buildCommitment(
            {
                processId:
                    "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex,
                buyer: buyerAccount.address,
                seller: sellerAccount.address,
                token: tokenAddress,
                payment: PAYMENT,
                runningTotal: PAYMENT,
                checkoutHash,
                salt: 42n,
                commitDeadline: computeDeadline(await readChainTimestamp(publicClient)),
            },
            domain,
        );

        // ── 2. Sign + submit Commit ─────────────────────────────

        const buyerSig = await buyerWallet.signTypedData(typedData);
        const sellerSig = await sellerWallet.signTypedData(typedData);

        // What the order costs, from the operator's quote, and the allowance
        // for it, granted by the buyer.
        const quote = await sequencerClient.quote();
        expect(quote.operator.toLowerCase()).toBe(operatorOf(relay).toLowerCase());
        const allowance = await grantAllowance(publicClient, buyerWallet, quote.operator, batchOrderCost(quote, true).allowance);
        const payment = batchPayment(agreement, allowance);

        // The relay takes no commit nobody pays for, and no provenance leaf
        // the signed agreement does not hold.
        await expect(sequencerClient.submitCommit(commitment, buyerSig, sellerSig)).rejects.toThrow(/carries no payment/);
        const elsewhere = { ...payment, provenance: { ...payment.provenance!, process_design_hash: keccak256("0x01") } };
        await expect(sequencerClient.submitCommit(commitment, buyerSig, sellerSig, elsewhere)).rejects.toThrow(/provenance leaf/);

        const ethOf = (who: Address) => publicClient.getBalance({ address: who });
        const buyerEthBefore = await ethOf(buyerAccount.address);
        const designerEthBefore = await ethOf(designerWallet.account.address);
        const commitResult = await sequencerClient.submitCommit(
            commitment,
            buyerSig,
            sellerSig,
            payment,
        );
        expect(typeof commitResult.id).toBe("number");

        // ── 3. Sign + submit the seller's attestation ───────────
        // For root orders, processId = the commitment's EIP-712 digest.

        // computeOrderHash derives the root processId itself from the
        // signed commitment (processId = 0) — pass the ORIGINAL struct.
        const processId = hashTypedData(typedData) as Hex;
        const orderHash = computeOrderHash(commitment, 31337, batchVerifierAddress);

        const clauseDataHash = keccak256(stringToHex(CLAUSE_DATA));
        const attestTyped = batchAttestationTypedData(
            "seller",
            { target: commitment, clauseId: clauseKey, stage: 0, contentRef, clauseDataHash, proof: clauseProof },
            31337,
            batchVerifierAddress,
        );
        // The SDK signs over the order's id under the verifier's domain.
        expect(attestTyped.message.orderHash).toBe(orderHash);
        const attestSig = await sellerWallet.signTypedData(attestTyped);

        const attestResult = await sequencerClient.submitAttestAsSeller({
            target: commitment,
            clauseId: clauseKey,
            stage: 0,
            contentRef,
            sellerSig: attestSig,
            clauseDataHash,
            inclusionProof: clauseProof,
        });
        expect(typeof attestResult.id).toBe("number");

        // ── 4. Wait for batch 1: bonds pulled, attestation emitted ──

        await waitForBatchCount(sequencerClient, 1);

        const [buyerBalAfterCommit, sellerBalAfterCommit, verifierBalAfterCommit] =
            await tokenBalances(publicClient, tokenAddress, buyerAccount.address, sellerAccount.address, batchVerifierAddress);

        expect(buyerBalAfterCommit).toBe(0n);
        expect(sellerBalAfterCommit).toBe(0n);
        expect(verifierBalAfterCommit).toBe(bonds.buyerBond + bonds.sellerBond);

        // The verifier re-emitted the proven attestation — checked from
        // the chain, not from the sequencer's own report.
        const attestationLogs = await publicClient.getContractEvents({
            address: batchVerifierAddress,
            abi: BATCH_VERIFIER_ABI,
            eventName: "Attestation",
            fromBlock: 0n,
        });
        expect(attestationLogs.length).toBe(1);
        expect(attestationLogs[0].args.orderHash).toBe(orderHash);
        expect(attestationLogs[0].args.attester?.toLowerCase()).toBe(
            sellerAccount.address.toLowerCase(),
        );
        expect(attestationLogs[0].args.contentRef).toBe(contentRef);

        // The same transaction carried the order's payment: sent to the
        // operator's own account, it paid the designer, the DAO and the
        // founder the direct path's fee at the latest base fee, out of the
        // buyer's ETH, and drew the order's share of the gas for the operator.
        const landing = await publicClient.getTransaction({ hash: attestationLogs[0].transactionHash });
        expect(landing.to?.toLowerCase()).toBe(quote.operator.toLowerCase());
        const planned = await publicClient.getBlock({ blockNumber: landing.blockNumber! - 1n });
        const fee = orderFee(true, planned.baseFeePerGas!);
        const shares = orderFeeShares(fee, { designer: designerWallet.account.address, dao: ORDER_FEE_DAO, founder: ORDER_FEE_FOUNDER });
        expect(await ethOf(designerWallet.account.address) - designerEthBefore).toBe(shares[0].value);
        expect(await ethOf(ORDER_FEE_DAO)).toBe(shares[1].value);
        expect(await ethOf(ORDER_FEE_FOUNDER)).toBe(shares[2].value);
        const receipt = await publicClient.getTransactionReceipt({ hash: landing.hash });
        const gasShare = buyerEthBefore - (await ethOf(buyerAccount.address)) - fee;
        console.log(`[payment] gas used ${receipt.gasUsed}, charged ${gasShare / planned.baseFeePerGas!}, fee ${fee / planned.baseFeePerGas!} gas`);
        expect(gasShare).toBeGreaterThanOrEqual(receipt.gasUsed * planned.baseFeePerGas!);
        expect(gasShare).toBeLessThanOrEqual(BigInt(quote.max_gas_share) * planned.baseFeePerGas!);

        // ── 4b. The relay's state is the preimage of the verifier's root ──
        // The bonds now sit in the verifier, and only a batch built on the
        // state behind its root refunds them. Two chain-facing facts:

        // A relay that does not hold that state refuses to start. It never
        // builds on genesis against a verifier that is past it.
        const stateless = startSequencer(relay, {
            STATE_PATH: path.join(os.tmpdir(), `sequencer-state-e2e-${process.pid}-holds-nothing.json`),
            LISTEN_ADDR: `0.0.0.0:${SEQUENCER_PORT + 1}`,
        });
        let statelessOutput = "";
        stateless.stdout?.on("data", (chunk: Buffer) => (statelessOutput += chunk.toString()));
        stateless.stderr?.on("data", (chunk: Buffer) => (statelessOutput += chunk.toString()));
        const statelessExit = await new Promise<number | null>((resolve) => {
            const timer = setTimeout(() => {
                stateless.kill("SIGKILL");
                resolve(null);
            }, 2 * 60_000);
            // "close", not "exit": the pipes are drained by then, so the
            // refusal line is in `statelessOutput`.
            stateless.once("close", (code) => {
                clearTimeout(timer);
                resolve(code);
            });
        });
        expect(statelessOutput).toContain("does not hold the state behind the verifier's root");
        expect(statelessExit).toBe(2);

        // A second relay starts on the state it rebuilds from the chain:
        // started with REBUILD_FROM_CHAIN=1 and an empty STATE_PATH, it
        // replays the operation stream every landed batch logs, keeps the
        // rebuilt state, and starts on it because its root is the
        // verifier's. No relay serves its state to another. It settles the
        // next batch.
        const SECOND_URL = `http://127.0.0.1:${SEQUENCER_PORT + 2}`;
        expect(fs.existsSync(SECOND_STATE_PATH)).toBe(false);
        secondProcess = startSequencer(relay, {
            STATE_PATH: SECOND_STATE_PATH,
            REBUILD_FROM_CHAIN: "1",
            LISTEN_ADDR: `0.0.0.0:${SEQUENCER_PORT + 2}`,
        });
        attachLogs(secondProcess);
        await waitForSequencer(SECOND_URL, 10 * 60_000);
        const secondClient = new SequencerClient({ url: SECOND_URL });
        const rootAtRebuild = (await publicClient.readContract({
            address: batchVerifierAddress,
            abi: BATCH_VERIFIER_ABI,
            functionName: "stateRoot",
        })) as string;
        expect((await secondClient.status()).state_root.toLowerCase()).toBe(rootAtRebuild.toLowerCase());
        expect(fs.existsSync(SECOND_STATE_PATH), "the relay wrote the rebuilt state as its kept file").toBe(true);

        // The relay that built batch 1 restarts and resumes on its kept
        // state, beside the second; the batch below is the second's.
        await stopSequencer(sequencerProcess!);
        sequencerProcess = startSequencer(relay);
        attachLogs(sequencerProcess);
        await waitForSequencer(SEQUENCER_URL, 10 * 60_000);
        const onChainRoot = await publicClient.readContract({
            address: batchVerifierAddress,
            abi: BATCH_VERIFIER_ABI,
            functionName: "stateRoot",
        });
        expect((await sequencerClient.status()).state_root.toLowerCase()).toBe(
            (onChainRoot as string).toLowerCase(),
        );

        // ── 5. Sign + submit Resolve; wait for batch 2 ──────────

        // The process holds the one order: its cumulative value is that
        // order's expected cumulative value.
        const runningTotal = commitment.runningTotal;
        const buyerResolveSig = await buyerWallet.signTypedData({
            domain,
            types: RESOLVE_PROCESS_TYPES,
            primaryType: "ResolveProcess" as const,
            message: { processId, runningTotal },
        });

        const resolveResult = await secondClient.submitResolve(
            processId,
            runningTotal,
            [commitment],
            buyerResolveSig,
        );
        expect(typeof resolveResult.id).toBe("number");

        // The second relay settles it: its first batch, on the state it
        // took over.
        await waitForBatchCount(secondClient, 1, 5 * 60_000);

        // ── 6. Verify final token balances ──────────────────────

        const [buyerFinal, sellerFinal, verifierFinal] = await tokenBalances(publicClient, tokenAddress, buyerAccount.address, sellerAccount.address, batchVerifierAddress);

        // Buyer gets payment back (bond was 2×payment, net payout = payment);
        // seller gets 3×payment; the verifier retains nothing.
        expect(buyerFinal).toBe(PAYMENT);
        expect(sellerFinal).toBe(3n * PAYMENT);
        expect(verifierFinal).toBe(0n);

        // ── 7. State root advanced; both batches resolved ────────

        const finalRoot = (await publicClient.readContract({
            address: batchVerifierAddress,
            abi: BATCH_VERIFIER_ABI,
            functionName: "stateRoot",
        })) as Hex;
        expect(finalRoot).not.toBe(computeGenesisRoot());

        const finalBatchCount = (await publicClient.readContract({
            address: batchVerifierAddress,
            abi: BATCH_VERIFIER_ABI,
            functionName: "batchCount",
        })) as bigint;
        expect(finalBatchCount).toBe(2n);

        const status = await secondClient.status();
        expect(status.batches_settled, "the second relay settled batch 2").toBe(1);
        expect(status.pending_ops).toBe(0);
        expect(status.state_root.toLowerCase()).toBe(finalRoot.toLowerCase());
        // The first relay landed batch 1, then was restarted: its count is of
        // the batches it has landed since it started, which is none. The chain,
        // not a relay, says how many batches landed (batchCount, above).
        expect((await sequencerClient.status()).batches_settled, "the restarted first relay has landed nothing since").toBe(0);

        // ── 8. What the chain carries, read as a stranger reads it ──
        // The verifier publishes the batched order as FigaroCore publishes a
        // direct one: the same events, in the transactions that landed the
        // commit and the resolution. No relay is asked.
        const [committed] = await publicClient.getContractEvents({
            address: batchVerifierAddress, abi: CORE_ABI, eventName: "OrderCommitted",
            args: { orderHash }, fromBlock: 0n,
        });
        const [resolved] = await publicClient.getContractEvents({
            address: batchVerifierAddress, abi: CORE_ABI, eventName: "OrderResolved",
            args: { orderHash }, fromBlock: 0n,
        });
        expect(committed, "the chain names the commit").toBeDefined();
        expect(resolved, "the chain names the resolution").toBeDefined();
        expect(committed.args.processId).toBe(processId);
        expect(committed.args.seller?.toLowerCase()).toBe(sellerAccount.address.toLowerCase());
        expect(committed.args.payment).toBe(PAYMENT);
        expect(resolved.args.sellerPayout).toBe(3n * PAYMENT);
        expect(resolved.args.buyerPayout).toBe(PAYMENT);
        expect(committed.transactionHash).not.toBe(resolved.transactionHash);

        // ── 9. The SDK's readers, on the events the verifier emitted ──
        // Every reader below is also tested on hand-encoded logs; here it
        // reads what the deployed verifier wrote for the batched order.
        const addresses = { core: coreAddress, batchVerifier: batchVerifierAddress };
        const read = await fetchCoreEvents(publicClient, addresses);
        expect(read.orderCommitted.filter((e) => e.processId === processId)
            .map((e) => [e.orderHash, e.buyer, e.seller, e.payment, e.runningTotal, e.checkoutHash]))
            .toEqual([[orderHash, buyerAccount.address, sellerAccount.address, PAYMENT, PAYMENT, checkoutHash]]);
        expect(read.orderResolved.filter((e) => e.processId === processId).map((e) => [e.orderHash, e.sellerPayout, e.buyerPayout]))
            .toEqual([[orderHash, 3n * PAYMENT, PAYMENT]]);
        expect(read.processResolved.filter((e) => e.processId === processId).map((e) => [e.buyer, e.orderCount]))
            .toEqual([[buyerAccount.address, 1n]]);
        expect(await fetchProcessesResolved(publicClient, addresses, [processId]))
            .toEqual([{ processId, resolved: true, resolvedBlock: Number(resolved.blockNumber) }]);
        expect(await fetchRunningTotal(publicClient, coreAddress, processId, { batchVerifier: batchVerifierAddress })).toBe(PAYMENT);
        const attested = (await fetchAttestationRecords(publicClient, addresses)).filter((a) => a.orderHash === orderHash);
        expect(attested.map((a) => [a.processId, a.attester, a.clauseId, a.stage, a.contentRef, a.universe]))
            .toEqual([[processId, sellerAccount.address, clauseKey, 0, contentRef, "batch"]]);
    }, 5 * 60_000);
    // ── The pass test of the batch design ─────────────────────────────────
    // Batch and Core are equivalent: with every relay's state file
    // deleted and every relay stopped, a stranger rebuilds the state behind
    // the verifier's root from the chain alone, and the buyer, or anyone
    // carrying the buyer's signed resolve, proves and submits the resolution.
    // The chain also carries the commitment in the Core's own event shape, so
    // the event readers find batched trade where they find direct trade.
    //
    // The rebuild-from-chain start is `REBUILD_FROM_CHAIN=1`
    // (`prover/sequencer/src/rebuild.rs`): it replays every landed batch's
    // operation stream from the verifier's logs and holds each root to
    // the one the batch's log names. The formal twin is `formal/RelayState.tla`'s
    // `OpsOnChain` and `StartFromChain`.
    it(
        "the pass test: every relay's state deleted, a relay rebuilds from the chain alone and the buyer's resolve pays out",
        async () => {
            // ── 1. A second order, committed through the relay in step ──
            // The second relay settled batch 2, so it holds the verifier's
            // root; the first relay is out of step and builds nothing.
            const inStep = new SequencerClient({ url: `http://127.0.0.1:${SEQUENCER_PORT + 2}` });
            await fundBonds(publicClient, deployerWallet, tokenAddress, batchVerifierAddress, [[buyerWallet, bonds.buyerBond], [sellerWallet, bonds.sellerBond]]);

            const domain = buildDomain(31337, batchVerifierAddress);
            const { commitment, typedData } = buildCommitment(
                {
                    processId:
                        "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex,
                    buyer: buyerAccount.address,
                    seller: sellerAccount.address,
                    token: tokenAddress,
                    payment: PAYMENT,
                    runningTotal: PAYMENT,
                    checkoutHash,
                    salt: 43n,
                    commitDeadline: computeDeadline(await readChainTimestamp(publicClient)),
                },
                domain,
            );
            const buyerSig = await buyerWallet.signTypedData(typedData);
            const sellerSig = await sellerWallet.signTypedData(typedData);
            const quote = await inStep.quote();
            const allowance = await grantAllowance(publicClient, buyerWallet, quote.operator, batchOrderCost(quote, true).allowance, 1n);
            await inStep.submitCommit(commitment, buyerSig, sellerSig, batchPayment(agreement, allowance));
            const processId = hashTypedData(typedData) as Hex;
            const orderHash = computeOrderHash(commitment, 31337, batchVerifierAddress);
            await waitForBatchCount(inStep, 2, 5 * 60_000);

            const rootAfterCommit = (await publicClient.readContract({
                address: batchVerifierAddress, abi: BATCH_VERIFIER_ABI, functionName: "stateRoot",
            })) as Hex;
            expect((await publicClient.readContract({
                address: tokenAddress, abi: ERC20_ABI, functionName: "balanceOf",
                args: [batchVerifierAddress],
            })) as bigint, "both bonds sit in the verifier").toBe(bonds.buyerBond + bonds.sellerBond);

            // ── 2. The chain carries the commitment, in the Core's shape ──
            // A stranger's first fact: the verifier emitted `OrderCommitted`
            // for this order, as `FigaroCore` would have.
            const committedLogs = await publicClient.getContractEvents({
                address: batchVerifierAddress,
                abi: CORE_ABI,
                eventName: "OrderCommitted",
                args: { orderHash },
                fromBlock: 0n,
            });
            expect(committedLogs.length, "the batch published the commitment on the chain").toBe(1);

            // ── 3. Every relay stopped, every copy of the state gone ──
            if (sequencerProcess) {
                await stopSequencer(sequencerProcess);
                sequencerProcess = null;
            }
            if (secondProcess) {
                await stopSequencer(secondProcess);
                secondProcess = null;
            }
            removeRelayState(STATE_PATH, SECOND_STATE_PATH);
    
            // ── 4. The buyer proves and settles its own resolve ──
            // `proveAndSettle` starts the relay program on the buyer's machine
            // with nothing but the chain: it rebuilds the state behind the
            // verifier's root from the verifier's logs (REBUILD_FROM_CHAIN=1),
            // takes the buyer's signed resolve, proves the batch and lands it,
            // and answers with the transaction that resolved the process.
            const runningTotal = commitment.runningTotal;
            const buyerResolveSig = await buyerWallet.signTypedData({
                domain,
                types: RESOLVE_PROCESS_TYPES,
                primaryType: "ResolveProcess" as const,
                message: { processId, runningTotal },
            });
            const settled = await proveAndSettle(
                {
                    relayBinary: sequencerBinaryPath(),
                    rpcUrl: ANVIL_URL,
                    batchVerifier: batchVerifierAddress,
                    submitterKey: relay.privateKey,
                    env: {
                        BATCH_INTERVAL_SECS: "2",
                    },
                    timeoutMs: 10 * 60_000,
                },
                { processId, runningTotal, commitments: [commitment], buyerSignature: buyerResolveSig },
            );
            const receipt = await publicClient.getTransactionReceipt({ hash: settled.transactionHash });
            expect(receipt.status).toBe("success");
            expect(receipt.to?.toLowerCase()).toBe(batchVerifierAddress.toLowerCase());
            expect((await publicClient.readContract({
                address: batchVerifierAddress, abi: BATCH_VERIFIER_ABI, functionName: "batchCount",
            })) as bigint, "the batch the buyer landed is the verifier's last").toBe(settled.batchId);
            expect(
                ((await publicClient.readContract({
                    address: batchVerifierAddress, abi: BATCH_VERIFIER_ABI, functionName: "stateRoot",
                })) as Hex).toLowerCase(),
                "the root moved past the one the commit left",
            ).not.toBe(rootAfterCommit.toLowerCase());

            // ── 6. Paid out: the chain's facts ──
            const [buyerFinal, sellerFinal, verifierFinal] = await tokenBalances(publicClient, tokenAddress, buyerAccount.address, sellerAccount.address, batchVerifierAddress);
            // The first order left the buyer P and the seller 3P; this one adds the same.
            expect(buyerFinal).toBe(2n * PAYMENT);
            expect(sellerFinal).toBe(6n * PAYMENT);
            expect(verifierFinal).toBe(0n);
            const resolvedLogs = await publicClient.getContractEvents({
                address: batchVerifierAddress,
                abi: CORE_ABI,
                eventName: "OrderResolved",
                args: { orderHash },
                fromBlock: 0n,
            });
            expect(resolvedLogs.length, "the batch published the resolution on the chain").toBe(1);
        },
        15 * 60_000,
    );

    // A relay that refuses to start is reported with its own words: pointed at
    // a contract that is no batch verifier, the relay cannot read a state root
    // from it, so the rebuild from the chain fails and the relay refuses to
    // start; proveAndSettle rejects with that output and lands nothing.
    it("proveAndSettle reports a relay that refuses to start, with the relay's own output", async () => {
        const countBefore = (await publicClient.readContract({
            address: batchVerifierAddress, abi: BATCH_VERIFIER_ABI, functionName: "batchCount",
        })) as bigint;
        await expect(
            proveAndSettle(
                {
                    relayBinary: sequencerBinaryPath(),
                    rpcUrl: ANVIL_URL,
                    batchVerifier: tokenAddress,
                    submitterKey: relay.privateKey,
                    timeoutMs: 2 * 60_000,
                },
                {
                    processId: `0x${"11".repeat(32)}` as Hex,
                    runningTotal: 1n,
                    commitments: [],
                    buyerSignature: `0x${"22".repeat(65)}` as Hex,
                },
            ),
        ).rejects.toThrow(/the relay exited with 2 before it was ready[\s\S]*refusing to start/);
        expect((await publicClient.readContract({
            address: batchVerifierAddress, abi: BATCH_VERIFIER_ABI, functionName: "batchCount",
        })) as bigint).toBe(countBefore);
    }, 3 * 60_000);
});
