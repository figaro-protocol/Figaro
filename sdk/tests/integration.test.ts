/**
 * Integration test: the SDK ROUND-TRIP against Anvil, one of the SDK's chain
 * files (vitest.chain.config.ts). It proves SDK ARTIFACTS survive
 * a real chain: a built+signed commitment is accepted by FigaroCore through
 * the SDK's own `commit` write, events fetch and reconstruct, and the
 * reconstructed commitment resolves through the SDK's `resolveProcess`. It
 * asserts NO FigaroCore math — bond/resolution amounts are Foundry/Certora-owned
 * (K-1/2/3/6; SDK-mirror parity lives in the Foundry parity vectors), and
 * `calculateResolution` is unit-tested in bonds.test.ts.
 *
 * Requires Anvil running at http://127.0.0.1:8545 (or at `ANVIL_URL`) and the
 * contracts built into out/ (`forge build`). With no Anvil reachable the file
 * fails at collection, naming the URL it tried. `npm test` does not select
 * this file; `npm run test:chain` does, and prover-ci's `sp1` job runs it on
 * the Anvil it starts for the batch files. The writes' arguments are pinned
 * hermetically in autonomous.test.ts.
 *
 * Flow:
 *   1. Deploy MockERC20 + FigaroCore
 *   2. Mint tokens, approve bonds
 *   3. Build commitment via SDK, sign, commit
 *   4. Fetch events via SDK, reconstruct state
 *   5. Resolve process from the reconstruction, reconstruct again
 *
 * One case sends an agent's commit through `executeAction`, the order fee's
 * three transfers and the commit in one Multicall3 transaction, and reads each
 * recipient's balance (docs/DESIGN_DECISIONS.md § 62).
 */

import { describe, it, expect, beforeAll } from "vitest";
import { createPublicClient, createWalletClient, http, type Hex, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";

import {
    CORE_ABI,
    KEY_REGISTRY_ABI,
    MULTICALL3_ADDRESS,
    PROCESS_DESIGN_KIND,
    computeOrderHash,
    founderOf,
    orderFee,
    fetchCoreEvents,
    Topology,
    buildCommitment,
    buildDomain,
    calculateBonds,
    COMMITMENT_TYPES,
    OrderState,
    parseOrderCommittedLogs,
} from "../src/index.js";
import {
    executeAction,
    resolveProcess,
    buildQuoteRequest,
    requestQuotes,
    makeSellerQuoteHandler,
    InProcessChannel,
    type OfferPolicy,
} from "../src/agent/index.js";
import { jobLine } from "./offerHandshake.js";
import type { FigaroAddresses } from "../src/types.js";
import { labelHash } from "./hex.js";
import {
    ANVIL_URL, MOCK_ERC20_ABI, REGISTRATION_DEPOSIT, deployContract, deployKeyRegistry, fundBonds, installDaoCode, installMulticall3, loadBytecode, requireAnvil,
    signRootOrder, tokenBalances,
} from "./batchHarness.js";
import { commitDirect } from "./commitDirect.js";
import { buildFundingLegReceipts } from "./fundingLegReceipts.js";
import { readFundingLegs } from "../src/derive/fundingLegs.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { CHAIN_ID } from "./parties.js";

// ── The chain, or the file fails ────────────────────────────────────────────

// Read once at collection: a dead chain fails the file before any test is
// counted.
await requireAnvil();

// ── Anvil pre-funded accounts ───────────────────────────────────────────────

const BUYER_KEY = ANVIL_KEYS[0] as Hex;
const SELLER_KEY = ANVIL_KEYS[1] as Hex;

const buyerAccount = privateKeyToAccount(BUYER_KEY);
const sellerAccount = privateKeyToAccount(SELLER_KEY);

// ── Test suite ──────────────────────────────────────────────────────────────

describe("SDK Integration (Anvil)", () => {
    const transport = http(ANVIL_URL);

    // cacheTime: 0 — viem's default (chain.blockTime/3, 4000ms for the foundry
    // preset which declares no blockTime) caches `getBlockNumber()` across
    // calls. This suite's whole lifecycle (commit → resolve → re-fetch) runs
    // well under that window on local Anvil, so a cached block number from the
    // FIRST fetchCoreEvents call silently starves the SECOND of the blocks the
    // resolve landed in — the resolved process reads back as still-active.
    // Every read here must see the chain's actual current tip.
    const publicClient = createPublicClient({ chain: foundry, transport, cacheTime: 0 });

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

    let coreAddress: Address;
    let tokenAddress: Address;
    let addresses: FigaroAddresses;

    beforeAll(async () => {
        // Deploy MockERC20
        tokenAddress = await deployContract(publicClient, buyerWallet, MOCK_ERC20_ABI, loadBytecode("MockERC20.sol/MockERC20.json"), ["TestToken", "TT"]);

        // Deploy FigaroCore
        coreAddress = await deployContract(publicClient, buyerWallet, CORE_ABI, loadBytecode("FigaroCore.sol/FigaroCore.json"));

        addresses = {
            core: coreAddress,
            attestationCoordinator: "0x0000000000000000000000000000000000000000" as Address,
            keyRegistry: "0x0000000000000000000000000000000000000000" as Address,
        };
    }, 30_000);

    it("full lifecycle: commit → reconstruct → resolve → verify", async () => {
        const PAYMENT = 100n * 10n ** 18n;
        // For root orders, runningTotal = payment after commit
        // So both bonds are 2 × payment
        const bonds = calculateBonds(PAYMENT, PAYMENT);

        // ── 1-2. Mint each party its bond and approve FigaroCore for it ──
        await fundBonds(publicClient, buyerWallet, tokenAddress, coreAddress, [[buyerWallet, bonds.buyerBond], [sellerWallet, bonds.sellerBond]]);

        // ── 3. Build commitment via SDK ─────────────────────────────────
        const domain = buildDomain(CHAIN_ID, coreAddress);
        const checkoutHash = "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex;

        // Deadline derives from CHAIN time — block.timestamp is FigaroCore's
        // clock, and a persisted devnet (or a skewed device clock) can sit
        // far from wall time; the wall-clock default reverts DeadlineExpired.
        const chainNow = (await publicClient.getBlock({ blockTag: "latest" })).timestamp;

        const { commitment, typedData } = buildCommitment(
            {
                processId: "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex,
                buyer: buyerAccount.address,
                seller: sellerAccount.address,
                token: tokenAddress,
                payment: PAYMENT,
                runningTotal: PAYMENT,
                checkoutHash,
                commitDeadline: chainNow + 3600n,
            },
            domain,
        );

        // ── 4. Sign (both parties) ──────────────────────────────────────
        const buyerSig = await buyerWallet.signTypedData(typedData);
        const sellerSig = await sellerWallet.signTypedData(typedData);

        // ── 5. Commit order on-chain through the SDK's write ────────────
        const { hash: commitHash } = await commitDirect(buyerWallet, publicClient, coreAddress, commitment, buyerSig, sellerSig);
        const commitReceipt = await publicClient.waitForTransactionReceipt({ hash: commitHash });
        expect(commitReceipt.status).toBe("success");

        // readFundingLegs reads a plain commit's real receipt: no leg, the
        // receipt's own OrderCommitted names the parties, and its logs are
        // the events, in the order, that the generated fixture
        // (fundingLegReceipts.ts) writes for a plain commit.
        const [committed] = parseOrderCommittedLogs(commitReceipt.logs);
        expect(committed?.transactionHash).toBe(commitHash);
        expect(readFundingLegs(commitReceipt.logs, committed!, sellerAccount.address)).toEqual([]);
        const generatedPlain = buildFundingLegReceipts().receipts.plainCommit.logs;
        expect(commitReceipt.logs.map((l) => l.topics[0])).toEqual(generatedPlain.map((l) => l.topics[0]));

        // ── 6. Fetch events and reconstruct state via SDK ───────────────
        const events = await fetchCoreEvents(publicClient, addresses, 0n);
        const topology = new Topology();
        topology.applyEvents(events);

        // There should be exactly one process with one order
        const active = topology.getActiveProcesses();
        expect(active.length).toBe(1);

        const process = active[0];
        expect(process.rootBuyer).toBe(buyerAccount.address);
        expect(process.orders.size).toBe(1);

        const order = Array.from(process.orders.values())[0];
        expect(order.buyer).toBe(buyerAccount.address);
        expect(order.seller).toBe(sellerAccount.address);
        expect(order.payment).toBe(PAYMENT);
        expect(order.state).toBe(OrderState.Active);

        // ── 7. Resolve process (buyer-only) through the SDK's write ─────
        const { hash: resolveHash } = await resolveProcess(buyerWallet, coreAddress, process.processId, [commitment]);
        const resolveReceipt = await publicClient.waitForTransactionReceipt({ hash: resolveHash });
        expect(resolveReceipt.status).toBe("success");

        // ── 8. Reconstruct post-resolution state ────────────────────────
        const events2 = await fetchCoreEvents(publicClient, addresses, 0n);
        const topology2 = new Topology();
        topology2.applyEvents(events2);

        const resolvedProcess = topology2.getProcess(process.processId);
        expect(resolvedProcess).toBeDefined();
        expect(resolvedProcess!.resolved).toBe(true);

        const resolvedOrder = Array.from(resolvedProcess!.orders.values())[0];
        expect(resolvedOrder).toBeDefined();
        expect(resolvedOrder!.state).toBe(OrderState.Resolved);
    }, 60_000);

    it("RFQ round-trip: quote request → counter-drafts → cheapest wins → commit → resolve; the loser holds NOTHING", async () => {
        const balances = (...holders: Address[]) => tokenBalances(publicClient, tokenAddress, ...holders);

        // The LOSING quoter: a wallet with ZERO tokens and ZERO approvals —
        // quoting is signature-only exposure, so it needs nothing to bid.
        const loserAccount = privateKeyToAccount(ANVIL_KEYS[2] as Hex); // anvil[2]
        const loserWallet = createWalletClient({ chain: foundry, transport, account: loserAccount });

        const CEILING = 1000n * 10n ** 18n;
        const WINNING_QUOTE = 500n * 10n ** 18n;
        const LOSING_QUOTE = 700n * 10n ** 18n;
        const ctx = { chainId: CHAIN_ID, core: coreAddress };

        // ── 1. The buyer drafts one quote request per candidate at their
        //       ceiling; the priced fields name the buyer's OWN clause. ──
        const chainNow = (await publicClient.getBlock({ blockTag: "latest" })).timestamp;
        const processDesign = hydrateAuthored({
            agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} }, follows: [] }],
        });
        const GATE_SPECS = specSourceFromFixtures(["figaro-commerce"]);
        const pricedFields = [
            { clause: keyOf("figaro-commerce"), path: "lineItems.0.unitPrice" },
        ];
        const requestFor = (candidate: Address) => buildQuoteRequest({
            processDesign: processDesign, buyer: buyerAccount.address, seller: candidate, token: tokenAddress,
            ceiling: CEILING, chainId: CHAIN_ID, core: coreAddress, pricedFields,
            deadline: chainNow + 3600n, specs: GATE_SPECS,
            overrides: {
                [keyOf("figaro-commerce")]: jobLine("0"),
            },
        });

        // ── 2. Both candidates price and countersign over the channel. ──
        const quotePolicy: OfferPolicy = { requireRootShape: true, tokenAllowlist: [tokenAddress], maxValue: CEILING };
        const channel = new InProcessChannel();
        channel.register(sellerAccount.address, makeSellerQuoteHandler(sellerWallet, ctx, { quote: () => WINNING_QUOTE, policy: quotePolicy, specs: GATE_SPECS, readDesign: async () => processDesign, readProfile: profileBinding(processDesign), chainClient: publicClient }));
        channel.register(loserAccount.address, makeSellerQuoteHandler(loserWallet, ctx, { quote: () => LOSING_QUOTE, policy: quotePolicy, specs: GATE_SPECS, readDesign: async () => processDesign, readProfile: profileBinding(processDesign), chainClient: publicClient }));
        const drafts = [requestFor(sellerAccount.address), requestFor(loserAccount.address)];
        const { replies, winner } = await requestQuotes(channel, drafts, { ...ctx, specs: GATE_SPECS });
        expect(replies).toHaveLength(2);
        expect(winner!.reply.commitment.seller.toLowerCase()).toBe(sellerAccount.address.toLowerCase());
        expect(winner!.reply.commitment.payment).toBe(WINNING_QUOTE);

        // ── 3. Fund + approve ONLY the parties that commit; baselines. ──
        const bonds = calculateBonds(WINNING_QUOTE, WINNING_QUOTE);
        await fundBonds(publicClient, buyerWallet, tokenAddress, coreAddress, [[buyerWallet, bonds.buyerBond], [sellerWallet, bonds.sellerBond]]);
        const [buyer0, winner0, loser0, core0] = await balances(buyerAccount.address, sellerAccount.address, loserAccount.address, coreAddress);
        expect(loser0, "the losing quoter holds ZERO tokens — quoting needed none").toBe(0n);

        // ── 4. The buyer signs EXACTLY ONE quote — the selection — and
        //       commits it. The winner's countersignature is already on the
        //       struct; the losing quote expires inert at its deadline. ──
        const domain = buildDomain(CHAIN_ID, coreAddress);
        const buyerSig = await buyerWallet.signTypedData({
            domain, types: COMMITMENT_TYPES, primaryType: "Commitment", message: winner!.reply.commitment,
        });
        const commitReceipt = await commitDirect(buyerWallet, publicClient, coreAddress, winner!.reply.commitment, buyerSig, winner!.reply.sellerSig!)
            .then(({ hash }) => publicClient.waitForTransactionReceipt({ hash }));
        expect(commitReceipt.status).toBe("success");
        {
            const [b, w, c] = await balances(buyerAccount.address, sellerAccount.address, coreAddress);
            expect(buyer0 - b, "buyer bonded 2× the QUOTED price, not the ceiling").toBe(bonds.buyerBond);
            expect(winner0 - w, "winner bonded 2× the quoted cumulative value").toBe(bonds.sellerBond);
            expect(c - core0, "the Core holds both bonds in the quote's denomination").toBe(bonds.buyerBond + bonds.sellerBond);
        }

        // ── 5. Resolve; resolution at the QUOTE — and the loser is
        //       bit-identically untouched. ──
        const events = await fetchCoreEvents(publicClient, addresses, 0n);
        const topology = new Topology();
        topology.applyEvents(events);
        const proc = topology.getActiveProcesses().find((p) =>
            Array.from(p.orders.values()).some((o) => o.payment === WINNING_QUOTE));
        expect(proc, "the quoted order's process is live on-chain").toBeDefined();
        const resolveReceipt = await resolveProcess(buyerWallet, coreAddress, proc!.processId, [winner!.reply.commitment])
            .then(({ hash }) => publicClient.waitForTransactionReceipt({ hash }));
        expect(resolveReceipt.status).toBe("success");
        const [buyerF, winnerF, loserF, coreF] = await balances(buyerAccount.address, sellerAccount.address, loserAccount.address, coreAddress);
        expect(buyer0 - buyerF, "buyer net paid exactly the winning quote").toBe(WINNING_QUOTE);
        expect(winnerF - winner0, "winner net earned exactly their quote").toBe(WINNING_QUOTE);
        expect(loserF - loser0, "the losing quoter is untouched — signature-only exposure").toBe(0n);
        expect(coreF - core0, "the Core's balance is back where it started").toBe(0n);
    }, 90_000);

    it("an agent's executeAction commits with the order fee: the three shares and the commit land in one transaction", async () => {
        await installMulticall3(publicClient);
        const keyRegistry = await deployKeyRegistry(publicClient, buyerWallet);

        // The design's designer: an account that receives nothing but its share.
        const designerWallet = createWalletClient({ chain: foundry, transport, account: privateKeyToAccount(generatePrivateKey()) });
        const design = labelHash("integration-fee-process-design");
        await publicClient.waitForTransactionReceipt({
            hash: await buyerWallet.sendTransaction({ to: designerWallet.account.address, value: 2n * REGISTRATION_DEPOSIT }),
        });
        await publicClient.waitForTransactionReceipt({
            hash: await designerWallet.writeContract({
                address: keyRegistry, abi: KEY_REGISTRY_ABI, functionName: "register",
                args: [PROCESS_DESIGN_KIND, design, "ipfs://integration-fee-process-design"], value: REGISTRATION_DEPOSIT,
            }),
        });

        const PAYMENT = 100n * 10n ** 18n;
        const bonds = calculateBonds(PAYMENT, PAYMENT);
        await fundBonds(publicClient, buyerWallet, tokenAddress, coreAddress, [[buyerWallet, bonds.buyerBond], [sellerWallet, bonds.sellerBond]]);
        const { commitment, buyerSig, sellerSig } = await signRootOrder(publicClient, buyerWallet, sellerWallet, {
            verifier: coreAddress, token: tokenAddress, payment: PAYMENT, checkoutHash: labelHash("integration-fee-order"), salt: 1n,
        });

        // A DAO of this test's own: the batch files read theirs as a whole balance.
        const dao = privateKeyToAccount(generatePrivateKey()).address;
        await installDaoCode(publicClient, dao);
        const recipients = [designerWallet.account.address, dao, founderOf(CHAIN_ID)];
        const ethOfRecipients = () => Promise.all(recipients.map((address) => publicClient.getBalance({ address })));
        const before = await ethOfRecipients();

        const sent = await executeAction(
            buyerWallet, publicClient, { ...addresses, keyRegistry, daoTreasury: dao },
            {
                type: "initiate-process", description: "", processId: commitment.processId, buyer: buyerAccount.address,
                processDesignHash: design, contentURI: "ipfs://integration-fee-process-design", registeredBy: designerWallet.account.address,
            },
            { commitment, buyerSig, sellerSig },
        );
        if (sent.sent !== "transaction") throw new Error("an initiation is sent as a transaction");
        const receipt = await publicClient.waitForTransactionReceipt({ hash: sent.hash });
        expect(receipt.status).toBe("success");
        expect(receipt.to?.toLowerCase()).toBe(MULTICALL3_ADDRESS.toLowerCase());

        // The order is committed, by that transaction.
        const orderHash = computeOrderHash(commitment, CHAIN_ID, coreAddress);
        const committed = await publicClient.getContractEvents({
            address: coreAddress, abi: CORE_ABI, eventName: "OrderCommitted", args: { orderHash }, fromBlock: 0n,
        });
        expect(committed.map((log) => log.transactionHash)).toEqual([sent.hash]);

        // Each recipient rose by its share of the fee at the base fee the
        // bundle was planned at: 60% the designer's, 30% the DAO's, the rest
        // the founder's.
        const planned = await publicClient.getBlock({ blockNumber: receipt.blockNumber - 1n });
        const fee = orderFee(true, planned.baseFeePerGas!);
        expect(fee).toBeGreaterThan(0n);
        const [designerShare, daoShare] = [(fee * 60n) / 100n, (fee * 30n) / 100n];
        const after = await ethOfRecipients();
        expect(after.map((balance, i) => balance - before[i])).toEqual([designerShare, daoShare, fee - designerShare - daoShare]);
    }, 90_000);
});
