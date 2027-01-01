/**
 * The agent loops on a chain: what each approves and commits, and what each
 * does when the chain refuses. The chain is a stand-in that holds one
 * allowance per owner, mines what a wallet sends, and reports a receipt.
 */
import { describe, it, expect } from "vitest";
import { decodeFunctionData, maxUint256, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildBuyerOffer, buildChainOffers, counterSignOffer, makeSellerOfferHandler, originateChain, originateProcess, type ChainNodeSpec } from "../src/agent/originate.js";
import { InProcessChannel, type CommitmentPayload } from "../src/agent/coordination.js";
import { CORE_ABI } from "../src/abis.js";
import { MULTICALL3_ADDRESS, type Call3Value } from "../src/orderFee.js";
import type { Commitment } from "../src/types.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import { FEE_DAO } from "./madeUpCommitment.js";
import { BUYER, COMMERCE_DESIGN as single, CTX, DEADLINE, SUB_ORDER_POLICY as policy, buyerW, verifies, walletOf } from "./offerHandshake.js";
import { CHAIN_ID, CORE, TOKEN } from "./parties.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { word } from "./hex.js";

const S0 = privateKeyToAccount(ANVIL_KEYS[1]);
const S1 = privateKeyToAccount(ANVIL_KEYS[2]);
const design = hydrateAuthored({
    agreements: [
        { id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} }, follows: [] },
        { id: "agreement-1", clauses: { [keyOf("figaro-courier-process")]: {} }, follows: ["agreement-0"] },
        { id: "agreement-2", clauses: { [keyOf("figaro-merchant-process")]: {} }, follows: ["agreement-0"] },
    ],
});
const SPECS = specSourceFromFixtures(["figaro-commerce", "figaro-courier-process", "figaro-merchant-process"]);
const meal = { [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "m", name: "Meal", quantity: 1, unitPrice: "1000" }] } };
const nodes: ChainNodeSpec[] = [
    { nodeId: "agreement-0", seller: S0.address, payment: 1000n, overrides: meal },
    { nodeId: "agreement-1", seller: S1.address, payment: 500n },
    { nodeId: "agreement-2", seller: S1.address, payment: 300n },
];
const ADDRESSES = { core: CORE, daoTreasury: FEE_DAO } as Parameters<typeof originateProcess>[2];

/** Every seller counter-signs, and approves nothing: the buyer's side is under test. */
function channelOf(processDesign: typeof design): InProcessChannel {
    const channel = new InProcessChannel();
    for (const seller of [S0, S1]) {
        channel.register(seller.address, (o: CommitmentPayload) =>
            counterSignOffer(walletOf(seller), o, CTX, SPECS, () => true, policy, processDesign, profileBinding(processDesign)));
    }
    return channel;
}

type ReplacementReason = "repriced" | "cancelled" | "replaced";
const REPLACEMENT = `0x${"ab".repeat(32)}` as Hex;

/** A transaction the wallet sent: an approval's `value`, or the `calls` of a commit's bundle. */
interface Sent { to: Address; functionName: string; value?: bigint; calls?: readonly Call3Value[] }

/**
 * The stand-in chain and one party's wallet on it: the buyer's, or `party`'s.
 * - `standing`: what the Core may pull of that party's tokens at the start.
 * - `refusesChange`: the token accepts an approval only from zero or to zero.
 * - `largest`: the largest allowance the token holds; it refuses a larger one.
 * - `reverts`: whether the n-th transaction sent (from 0) is mined and reverted.
 * - `replaces`: why the wallet put another transaction in place of the n-th, by
 *   viem's names; the replacement is mined under the hash `REPLACEMENT`.
 * - `nodeDown`: the node answers no simulation.
 */
function standIn(opts: {
    standing?: bigint; refusesChange?: boolean; largest?: bigint; nodeDown?: boolean;
    reverts?: (n: number, sent: Sent) => boolean; replaces?: (n: number) => ReplacementReason | undefined;
} = {}, party: WalletClient = buyerW) {
    let allowance = opts.standing ?? 0n;
    const sent: Sent[] = [];
    const reverted = new Set<Hex>();
    const replaced = new Map<Hex, ReplacementReason>();
    const refused = (value: bigint) => (!!opts.refusesChange && allowance !== 0n && value !== 0n) || value > (opts.largest ?? maxUint256);
    const publicClient = {
        getChainId: async () => CHAIN_ID,
        getBlock: async () => ({ gasLimit: 30_000_000n, baseFeePerGas: 10n ** 9n, timestamp: DEADLINE - 600n }),
        getCode: async () => "0x6000" as Hex,
        call: async () => ({ data: undefined }),
        readContract: async (a: { functionName: string }) => {
            if (a.functionName === "allowance") return allowance;
            // The Core's record of the process: one order stands in it.
            return [BUYER.address, TOKEN, 1000n, 1n] as const;
        },
        simulateContract: async (a: { functionName: string; args: readonly unknown[] }) => {
            if (a.functionName === "approve") {
                if (opts.nodeDown) throw new Error("fetch failed");
                if (refused(a.args[1] as bigint)) throw new Error("execution reverted: the token refuses this allowance");
                return { result: true };
            }
            return { result: (a.args[0] as readonly unknown[]).map(() => ({ success: true, returnData: "0x" as Hex })) };
        },
        waitForTransactionReceipt: async ({ hash, onReplaced }: { hash: Hex; onReplaced?: (by: { reason: ReplacementReason; transaction: { hash: Hex } }) => void }) => {
            const reason = replaced.get(hash);
            if (reason) onReplaced?.({ reason, transaction: { hash: REPLACEMENT } });
            return { status: reverted.has(hash) ? "reverted" : "success" };
        },
    } as unknown as PublicClient;
    const wallet = {
        ...party,
        writeContract: async (a: { address: Address; functionName: string; args: readonly unknown[] }) => {
            const n = sent.length;
            const hash = word(n + 1);
            const approval = a.functionName === "approve";
            const record: Sent = { to: a.address, functionName: a.functionName, ...(approval ? { value: a.args[1] as bigint } : { calls: a.args[0] as readonly Call3Value[] }) };
            sent.push(record);
            // The transaction is mined a moment after it is sent.
            await new Promise((r) => setTimeout(r, 0));
            const reason = opts.replaces?.(n);
            if (reason) replaced.set(hash, reason);
            if (reason && reason !== "repriced") return hash;
            if (opts.reverts?.(n, record) || (approval && refused(record.value!))) reverted.add(hash);
            else if (approval) allowance = record.value!;
            return hash;
        },
    } as unknown as WalletClient;
    return { publicClient, wallet, sent, allowance: () => allowance };
}

const one = { processDesign: single, token: TOKEN, chainId: CHAIN_ID, core: CORE, seller: S0.address, payment: 1000n, deadline: DEADLINE, specs: SPECS, overrides: meal, channel: channelOf(single) };
const chain = { processDesign: design, token: TOKEN, chainId: CHAIN_ID, core: CORE, nodes, salt: () => 42n, deadline: DEADLINE, specs: SPECS, channel: channelOf(design) };
const approvals = (sent: Sent[]) => sent.filter((s) => s.functionName === "approve").map((s) => s.value);
const commits = (sent: Sent[]) => sent.filter((s) => s.to === MULTICALL3_ADDRESS);
/** What the first commit sent hands the Core: the order and its two signatures. */
function firstCommitted(sent: Sent[]) {
    const { args } = decodeFunctionData({ abi: CORE_ABI, data: commits(sent)[0]!.calls!.at(-1)!.callData });
    const [commitment, buyerSig, sellerSig] = args as readonly [Commitment, Hex, Hex];
    return { commitment, buyerSig, sellerSig };
}

describe("the buyer's approval of its bond", () => {
    it("approves twice the payment and then commits", async () => {
        const { publicClient, wallet, sent } = standIn();
        const out = await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([2000n]);
        expect(sent.map((s) => s.to)).toEqual([TOKEN, MULTICALL3_ADDRESS]);
        expect(out?.hash).toBe(word(2));
    });

    it("adds its bond to a standing allowance", async () => {
        const { publicClient, wallet, sent } = standIn({ standing: 5n });
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([2005n]);
    });

    it.each<[string, boolean, bigint[]]>([
        ["approves nothing when approveBond is false", false, []],
        ["approves its bond when approveBond is true", true, [2000n]],
    ])("%s, and commits", async (_what, approveBond, expected) => {
        const { publicClient, wallet, sent } = standIn();
        await originateProcess(wallet, publicClient, ADDRESSES, { ...one, approveBond });
        expect(approvals(sent)).toEqual(expected);
        expect(commits(sent)).toHaveLength(1);
    });

    it("returns null, and sends nothing, when the seller declines", async () => {
        const { publicClient, wallet, sent } = standIn();
        const channel = new InProcessChannel();
        channel.register(S0.address, async () => null);
        expect(await originateProcess(wallet, publicClient, ADDRESSES, { ...one, channel })).toBeNull();
        expect(sent).toEqual([]);
    });

    it("hands the Core each party's signature in its own place", async () => {
        const { publicClient, wallet, sent } = standIn();
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        const committed = firstCommitted(sent);
        expect(committed.commitment.payment).toBe(1000n);
        await verifies(committed);
    });

    it("sends no approval over the largest allowance a token holds, and commits", async () => {
        const { publicClient, wallet, sent } = standIn({ standing: maxUint256 });
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([]);
        expect(commits(sent)).toHaveLength(1);
    });

    it("holds the sum to the largest allowance a token holds", async () => {
        const { publicClient, wallet, sent } = standIn({ standing: maxUint256 - 1999n });
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([maxUint256]);
    });

    it("approves the exact sum one below that largest allowance", async () => {
        const { publicClient, wallet, sent } = standIn({ standing: maxUint256 - 2001n });
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([maxUint256 - 1n]);
    });

    it("leaves both bonds approved when two orders are originated at once", async () => {
        const { publicClient, wallet, sent, allowance } = standIn();
        await Promise.all([
            originateProcess(wallet, publicClient, ADDRESSES, one),
            originateProcess(wallet, publicClient, ADDRESSES, { ...one, salt: 7n }),
        ]);
        expect(approvals(sent)).toEqual([2000n, 4000n]);
        expect(allowance()).toBe(4000n);
    });

    it("sets the allowance to zero first where the token refuses to change a standing one", async () => {
        const { publicClient, wallet, sent, allowance } = standIn({ standing: 5n, refusesChange: true });
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([0n, 2005n]);
        expect(allowance()).toBe(2005n);
        expect(commits(sent)).toHaveLength(1);
    });

    it("sends one approval to such a token when nothing stands", async () => {
        const { publicClient, wallet, sent } = standIn({ refusesChange: true });
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([2000n]);
    });

    it("throws, and commits nothing, when its approval is mined and reverted", async () => {
        const { publicClient, wallet, sent } = standIn({ reverts: (n) => n === 0 });
        await expect(originateProcess(wallet, publicClient, ADDRESSES, one))
            .rejects.toThrow(/approveBond: the approval of 2000 of .* reverted on the chain \(transaction 0x0+1\)/);
        expect(commits(sent)).toHaveLength(0);
    });

    it("says the allowance is now zero when the approval after the zero one fails, commits nothing, and starts again from zero", async () => {
        const { publicClient, wallet, sent, allowance } = standIn({ standing: 5n, refusesChange: true, reverts: (n) => n === 1 });
        await expect(originateProcess(wallet, publicClient, ADDRESSES, one)).rejects.toThrow(
            /the allowance of .* is now zero, and no commit was sent\..* the 5 that stood was set to zero first, and the approval of 2005 .*reverted on the chain/,
        );
        expect(approvals(sent)).toEqual([0n, 2005n]);
        expect(allowance()).toBe(0n);
        expect(commits(sent)).toHaveLength(0);
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([0n, 2005n, 2000n]);
        expect(allowance()).toBe(2000n);
        expect(commits(sent)).toHaveLength(1);
    });

    it("keeps the largest allowance of a token that holds one below 256 bits, and commits", async () => {
        const largest = 2n ** 96n - 1n;
        const { publicClient, wallet, sent, allowance } = standIn({ standing: largest, largest });
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([]);
        expect(allowance()).toBe(largest);
        expect(commits(sent)).toHaveLength(1);
    });

    it("raises a standing allowance to the bond, never to zero, where the token's largest is below the sum", async () => {
        const { publicClient, wallet, sent } = standIn({ standing: 1500n, largest: 3000n });
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([2000n]);
        expect(commits(sent)).toHaveLength(1);
    });

    it("starts again from zero in a token that refuses both a change and the sum", async () => {
        const largest = 2n ** 96n - 1n;
        const { publicClient, wallet, sent, allowance } = standIn({ standing: largest, largest, refusesChange: true });
        await expect(originateProcess(wallet, publicClient, ADDRESSES, one)).rejects.toThrow(/is now zero, and no commit was sent/);
        expect(allowance()).toBe(0n);
        expect(commits(sent)).toHaveLength(0);
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(allowance()).toBe(2000n);
        expect(commits(sent)).toHaveLength(1);
    });

    it("leaves the standing allowance alone when the node cannot say whether the token accepts the sum", async () => {
        const { publicClient, wallet, sent, allowance } = standIn({ standing: 5n, nodeDown: true });
        await expect(originateProcess(wallet, publicClient, ADDRESSES, one)).rejects.toThrow("fetch failed");
        expect(sent).toEqual([]);
        expect(allowance()).toBe(5n);
    });

    it.each(["cancelled", "replaced"] as const)("throws, and commits nothing, when the wallet's approval was %s by another transaction", async (reason) => {
        const { publicClient, wallet, sent, allowance } = standIn({ replaces: (n) => (n === 0 ? reason : undefined) });
        await expect(originateProcess(wallet, publicClient, ADDRESSES, one))
            .rejects.toThrow(new RegExp(`the approval of 2000 of .* was not mined: the wallet put another transaction in its place \\(${reason}: .* by ${REPLACEMENT}\\)`));
        expect(allowance()).toBe(0n);
        expect(commits(sent)).toHaveLength(0);
    });

    it("commits after an approval the wallet sent again at another gas price", async () => {
        const { publicClient, wallet, sent } = standIn({ replaces: (n) => (n === 0 ? "repriced" : undefined) });
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(commits(sent)).toHaveLength(1);
    });

    it("lets a later approval run after one that failed", async () => {
        const { publicClient, wallet, sent, allowance } = standIn({ reverts: (n) => n === 0 });
        const [first, second] = await Promise.allSettled([
            originateProcess(wallet, publicClient, ADDRESSES, one),
            originateProcess(wallet, publicClient, ADDRESSES, { ...one, salt: 7n }),
        ]);
        expect(first.status).toBe("rejected");
        expect(second.status).toBe("fulfilled");
        expect(approvals(sent)).toEqual([2000n, 2000n]);
        expect(allowance()).toBe(2000n);
    });
});

describe("a chain of orders carried to its commits", () => {
    it("approves the buyer's bond over the whole chain once, then commits each order in turn", async () => {
        const { publicClient, wallet, sent } = standIn();
        const out = await originateChain(wallet, publicClient, ADDRESSES, chain);
        expect(approvals(sent)).toEqual([3600n]);
        expect(sent.map((s) => s.to)).toEqual([TOKEN, MULTICALL3_ADDRESS, MULTICALL3_ADDRESS, MULTICALL3_ADDRESS]);
        expect(out?.hashes).toHaveLength(3);
        // The root's seller is the one `verifies` recovers.
        await verifies(firstCommitted(sent));
    });

    it.each<[string, boolean, bigint[]]>([
        ["approves nothing when approveBond is false and the whole bond stands approved", false, []],
        ["adds its bond to what stands when approveBond is true", true, [7200n]],
    ])("%s, and commits every order", async (_what, approveBond, expected) => {
        const { publicClient, wallet, sent } = standIn({ standing: 3600n });
        await originateChain(wallet, publicClient, ADDRESSES, { ...chain, approveBond });
        expect(approvals(sent)).toEqual(expected);
        expect(commits(sent)).toHaveLength(3);
    });

    it("approves the bond of the orders signed when a node is given twice, by its last entry", async () => {
        const { publicClient, wallet, sent } = standIn();
        await originateChain(wallet, publicClient, ADDRESSES, { ...chain, nodes: [...nodes, { ...nodes[2]!, payment: 400n }] });
        expect(approvals(sent)).toEqual([3800n]);
        expect(commits(sent)).toHaveLength(3);
    });

    it("throws naming the order whose commit another transaction replaced, and sends no later one", async () => {
        const { publicClient, wallet, sent } = standIn({ replaces: (n) => (n === 2 ? "cancelled" : undefined) });
        await expect(originateChain(wallet, publicClient, ADDRESSES, chain))
            .rejects.toThrow(/the commit of agreement-1, after 1 of 3 orders were committed, was not mined/);
        expect(commits(sent)).toHaveLength(2);
    });

    it("returns the hash the chain holds for a commit sent again at another gas price", async () => {
        const { publicClient, wallet } = standIn({ replaces: (n) => (n === 2 ? "repriced" : undefined) });
        const out = await originateChain(wallet, publicClient, ADDRESSES, chain);
        expect(out?.hashes[1]).toBe(REPLACEMENT);
        expect(out?.hashes).toHaveLength(3);
    });

    it("throws naming the order whose commit reverted, and sends no later one", async () => {
        const { publicClient, wallet, sent } = standIn({ reverts: (n) => n === 2 });
        await expect(originateChain(wallet, publicClient, ADDRESSES, chain))
            .rejects.toThrow(/originateChain: the commit of agreement-1, after 1 of 3 orders were committed, reverted on the chain \(transaction 0x0+3\)/);
        expect(commits(sent)).toHaveLength(2);
    });

    it("throws on a last commit that reverted: no hashes are returned as for a finished trade", async () => {
        const { publicClient, wallet } = standIn({ reverts: (n) => n === 3 });
        await expect(originateChain(wallet, publicClient, ADDRESSES, chain))
            .rejects.toThrow(/the commit of agreement-2, after 2 of 3 orders were committed, reverted/);
    });
});

describe("the seller's approval of its bond, in its offer handler", () => {
    const sellerW = walletOf(S0);
    /** The seller's handler on `chainOf`, under `processDesign`. */
    const handlerOn = (chainOf: ReturnType<typeof standIn>, processDesign: typeof design, opts: { accept?: boolean; approveBond?: boolean } = {}) =>
        makeSellerOfferHandler(chainOf.wallet, chainOf.publicClient, ADDRESSES, {
            accept: () => opts.accept ?? true, policy, specs: SPECS, readDesign: async () => processDesign, readProfile: profileBinding(processDesign),
            ...(opts.approveBond !== undefined && { approveBond: opts.approveBond }),
        });
    const offerOf = (salt?: bigint) => buildBuyerOffer(buyerW, { ...one, ...(salt !== undefined && { salt }) });

    it("approves twice the running total, then returns its signature", async () => {
        const on = standIn({}, sellerW);
        const signed = await handlerOn(on, single)(await offerOf());
        expect(signed?.sellerSig).toBeDefined();
        expect(approvals(on.sent)).toEqual([2000n]);
        expect(on.sent.map((s) => s.to)).toEqual([TOKEN]);
    });

    it("approves nothing when approveBond is false, and still signs", async () => {
        const on = standIn({}, sellerW);
        expect((await handlerOn(on, single, { approveBond: false })(await offerOf()))?.sellerSig).toBeDefined();
        expect(on.sent).toEqual([]);
    });

    it("approves nothing for an offer it declines", async () => {
        const on = standIn({}, sellerW);
        expect(await handlerOn(on, single, { accept: false })(await offerOf())).toBeNull();
        expect(on.sent).toEqual([]);
    });

    it("sends no reply when its approval is mined and reverted", async () => {
        const on = standIn({ reverts: () => true }, sellerW);
        await expect(handlerOn(on, single)(await offerOf())).rejects.toThrow(/approveBond: the approval of 2000 of .* reverted on the chain/);
    });

    it("leaves both bonds approved when two offers are answered at once", async () => {
        const on = standIn({}, sellerW);
        const handler = handlerOn(on, single);
        const replies = await Promise.all([handler(await offerOf()), handler(await offerOf(7n))]);
        expect(replies.every((r) => !!r?.sellerSig)).toBe(true);
        expect(approvals(on.sent)).toEqual([2000n, 4000n]);
        expect(on.allowance()).toBe(4000n);
    });

    it("approves each bond of a seller that stands at two orders of one chain", async () => {
        // S1 sells agreement-1 at a running total of 1500 and agreement-2 at 1800.
        const on = standIn({}, walletOf(S1));
        const handler = handlerOn(on, design);
        const offers = await buildChainOffers(buyerW, chain);
        for (const o of offers.filter((x) => x.seller === S1.address)) expect((await handler(o.offer))?.sellerSig).toBeDefined();
        expect(approvals(on.sent)).toEqual([3000n, 6600n]);
    });

    it("answers a second offer in a token that refuses to change a standing allowance", async () => {
        const on = standIn({ standing: 5n, refusesChange: true }, sellerW);
        expect((await handlerOn(on, single)(await offerOf()))?.sellerSig).toBeDefined();
        expect(approvals(on.sent)).toEqual([0n, 2005n]);
    });
});
