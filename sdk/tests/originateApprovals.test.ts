/**
 * The agent loops on a chain: what each approves and commits, and what each
 * does when the chain refuses. The chain is a stand-in that holds one
 * allowance per owner, mines what a wallet sends, and reports a receipt.
 */
import { describe, it, expect } from "vitest";
import { maxUint256, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { counterSignOffer, originateChain, originateProcess, type ChainNodeSpec, type OfferPolicy } from "../src/agent/originate.js";
import { InProcessChannel, type CommitmentPayload } from "../src/agent/coordination.js";
import { MULTICALL3_ADDRESS } from "../src/orderFee.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import { FEE_DAO } from "./madeUpCommitment.js";
import { BUYER, CTX, DEADLINE, buyerW, walletOf } from "./offerHandshake.js";
import { CHAIN_ID, CORE, TOKEN } from "./parties.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";

const S0 = privateKeyToAccount(ANVIL_KEYS[1]);
const S1 = privateKeyToAccount(ANVIL_KEYS[2]);
const design = hydrateAuthored({
    agreements: [
        { id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} }, follows: [] },
        { id: "agreement-1", clauses: { [keyOf("figaro-courier-process")]: {} }, follows: ["agreement-0"] },
        { id: "agreement-2", clauses: { [keyOf("figaro-merchant-process")]: {} }, follows: ["agreement-0"] },
    ],
});
const single = hydrateAuthored({ agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} }, follows: [] }] });
const SPECS = specSourceFromFixtures(["figaro-commerce", "figaro-courier-process", "figaro-merchant-process"]);
const meal = { [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "m", name: "Meal", quantity: 1, unitPrice: "1000" }] } };
const nodes: ChainNodeSpec[] = [
    { nodeId: "agreement-0", seller: S0.address, payment: 1000n, overrides: meal },
    { nodeId: "agreement-1", seller: S1.address, payment: 500n },
    { nodeId: "agreement-2", seller: S1.address, payment: 300n },
];
const policy: OfferPolicy = { tokenAllowlist: [TOKEN], maxValue: 10_000n };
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

interface Sent { to: Address; functionName: string; value?: bigint }

/**
 * The stand-in chain and the buyer's wallet on it.
 * - `standing`: what the Core may pull of the buyer's tokens at the start.
 * - `refusesChange`: the token accepts an approval only from zero or to zero.
 * - `reverts`: whether the n-th transaction sent (from 0) is mined and reverted.
 */
function standIn(opts: { standing?: bigint; refusesChange?: boolean; reverts?: (n: number, sent: Sent) => boolean } = {}) {
    let allowance = opts.standing ?? 0n;
    const sent: Sent[] = [];
    const reverted = new Set<Hex>();
    const refused = (value: bigint) => !!opts.refusesChange && allowance !== 0n && value !== 0n;
    const publicClient = {
        getChainId: async () => CHAIN_ID,
        getBlock: async () => ({ gasLimit: 30_000_000n, baseFeePerGas: 10n ** 9n, timestamp: DEADLINE - 600n }),
        getCode: async () => "0x6000" as Hex,
        readContract: async (a: { functionName: string }) => {
            if (a.functionName === "allowance") return allowance;
            // The Core's record of the process: one order stands in it.
            return [BUYER.address, TOKEN, 1000n, 1n] as const;
        },
        simulateContract: async (a: { functionName: string; args: readonly unknown[] }) => {
            if (a.functionName === "approve") {
                if (refused(a.args[1] as bigint)) throw new Error("the token refuses to change a standing allowance");
                return { result: true };
            }
            return { result: (a.args[0] as readonly unknown[]).map(() => ({ success: true, returnData: "0x" as Hex })) };
        },
        waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ status: reverted.has(hash) ? "reverted" : "success" }),
    } as unknown as PublicClient;
    const wallet = {
        ...buyerW,
        writeContract: async (a: { address: Address; functionName: string; args: readonly unknown[] }) => {
            const n = sent.length;
            const hash = `0x${(n + 1).toString(16).padStart(64, "0")}` as Hex;
            const approval = a.functionName === "approve";
            const record: Sent = { to: a.address, functionName: a.functionName, ...(approval ? { value: a.args[1] as bigint } : {}) };
            sent.push(record);
            // The transaction is mined a moment after it is sent.
            await new Promise((r) => setTimeout(r, 0));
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

describe("the buyer's approval of its bond", () => {
    it("approves twice the payment and then commits", async () => {
        const { publicClient, wallet, sent } = standIn();
        const out = await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([2000n]);
        expect(sent.map((s) => s.to)).toEqual([TOKEN, MULTICALL3_ADDRESS]);
        expect(out?.hash).toBe(`0x${"2".padStart(64, "0")}`);
    });

    it("adds its bond to a standing allowance", async () => {
        const { publicClient, wallet, sent } = standIn({ standing: 5n });
        await originateProcess(wallet, publicClient, ADDRESSES, one);
        expect(approvals(sent)).toEqual([2005n]);
    });

    it("approves nothing when approveBond is false", async () => {
        const { publicClient, wallet, sent } = standIn();
        await originateProcess(wallet, publicClient, ADDRESSES, { ...one, approveBond: false });
        expect(approvals(sent)).toEqual([]);
        expect(commits(sent)).toHaveLength(1);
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
