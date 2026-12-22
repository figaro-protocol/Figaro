/**
 * The order fee each commit paid, as the audit and evidence reports read it
 * (`lib/data/audit/orderFeesPaid.ts`): from the calldata of the transaction
 * that committed the order, since the fee's transfers leave no event. A commit
 * sent to the Core itself paid none; a batched order's fee is named unread; a
 * transaction that cannot be read is named, never shown as no fee.
 */
import { describe, expect, it, vi } from "vitest";
import { encodeFunctionData } from "viem";
import { MULTICALL3_ABI, MULTICALL3_ADDRESS } from "@figaro-protocol/sdk";
import type { Unread } from "@figaro-protocol/sdk/derive";

const { CORE, VERIFIER } = vi.hoisted(() => ({
    CORE: "0x00000000000000000000000000000000000000c0",
    VERIFIER: "0x00000000000000000000000000000000000000b7",
}));
const h = vi.hoisted(() => ({ logs: [] as unknown[], tx: (async () => ({})) as (a: { hash: string }) => Promise<unknown> }));
vi.mock("@/lib/core/contracts", () => ({ getBatchVerifier: () => VERIFIER }));
vi.mock("@/lib/core/indexer", () => ({
    getAllOrderCommitted: async () => h.logs,
    getStringArg: (l: { args: Record<string, string> }, k: string) => l.args[k],
}));
vi.mock("@/lib/core/eventCache", () => ({ openHistoryView: async () => ({ client: { getTransaction: (a: { hash: string }) => h.tx(a) } }) }));

import { orderFeeDetails, readOrderFeePaid, readOrderFeesPaid, withOrderFees } from "@/lib/data/audit/orderFeesPaid";

const SENDER = "0x000000000000000000000000000000000000005e" as const;
const DESIGNER = "0x00000000000000000000000000000000000000d1" as const;
const DAO = "0x00000000000000000000000000000000000000da" as const;
const hash = (b: string) => `0x${b.repeat(32)}` as `0x${string}`;
/** A bundle that pays 0.0006 and 0.0004 ETH, then makes one call. */
const BUNDLE = encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3Value", args: [[
    { target: DESIGNER, allowFailure: false, value: 600_000_000_000_000n, callData: "0x" },
    { target: DAO, allowFailure: false, value: 400_000_000_000_000n, callData: "0x" },
    { target: CORE as `0x${string}`, allowFailure: false, value: 0n, callData: "0x12345678" },
]] });
const withFee = { from: SENDER, to: MULTICALL3_ADDRESS, input: BUNDLE };
const direct = { from: SENDER, to: CORE, input: "0x12345678" };

describe("readOrderFeePaid", () => {
    it("reads the payer, the fee and each transfer from a bundle, and nothing from a commit sent to the Core itself", async () => {
        const missing: Unread[] = [];
        const paid = await readOrderFeePaid({ getTransaction: async () => withFee }, hash("a1"), hash("0a"), missing);
        expect(paid?.payer).toBe(SENDER);
        expect(paid?.fee).toBe(10n ** 15n);
        expect(await readOrderFeePaid({ getTransaction: async () => direct as never }, hash("a1"), hash("0a"), missing)).toBeNull();
        expect(missing).toEqual([]);
    });

    it("names a transaction it could not read, and shows no fee for it", async () => {
        const missing: Unread[] = [];
        const paid = await readOrderFeePaid({ getTransaction: async () => { throw new Error("rpc"); } }, hash("a1"), hash("0a"), missing);
        expect(paid).toBeNull();
        expect(missing).toEqual([{
            part: `Order fee of order ${hash("0a")}`,
            orderHash: hash("0a"),
            reason: `the read of its commit transaction ${hash("a1")} failed, so no fee is shown; the order may have paid one`,
        }]);
    });
});

describe("orderFeeDetails", () => {
    it("states the fee in ETH, who paid it and each transfer, and nothing for a commit that carried none", async () => {
        const paid = await readOrderFeePaid({ getTransaction: async () => withFee }, hash("a1"), hash("0a"), []);
        const details = orderFeeDetails(paid);
        expect(details.orderFee).toBe("0.001 ETH");
        expect(details.orderFeePaidBy).toBe(SENDER);
        expect(details.orderFeePaidTo.toLowerCase()).toBe(`${DESIGNER} 0.0006 eth; ${DAO} 0.0004 eth`);
        expect(orderFeeDetails(null)).toEqual({});
    });
});

describe("readOrderFeesPaid", () => {
    const A = hash("0a"), B = hash("0b"), C = hash("0c"), D = hash("0d");
    it("reads each direct commit's transaction, names a batched order's fee unread, and skips an order with no commit log", async () => {
        h.logs = [
            { address: CORE, transactionHash: hash("a1"), args: { orderHash: A } },
            { address: CORE, transactionHash: hash("b1"), args: { orderHash: B } },
            { address: VERIFIER, transactionHash: hash("c1"), args: { orderHash: C } },
        ];
        h.tx = async ({ hash: tx }) => (tx === hash("a1") ? withFee : direct);
        const read = await readOrderFeesPaid(31337, [A.toUpperCase().replace("0X", "0x"), B, C, D]);
        expect([...read.byOrder.keys()]).toEqual([A]);
        expect(read.byOrder.get(A)?.fee).toBe(10n ** 15n);
        expect(read.missing).toEqual([{
            part: `Order fee of order ${C}`,
            orderHash: C,
            reason: "the order was committed in a batch, whose fee is paid in the transaction that landed the batch; this report does not read it",
        }]);
        const orders = withOrderFees([{ orderHash: A, n: 1 }, { orderHash: B, n: 2 }], read.byOrder);
        expect(orders).toEqual([{ orderHash: A, n: 1, orderFee: { payer: SENDER, amount: 10n ** 15n } }, { orderHash: B, n: 2 }]);
    });
});
