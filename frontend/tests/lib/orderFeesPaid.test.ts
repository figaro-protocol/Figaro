/**
 * The order fee each commit paid, as the audit and evidence reports read it
 * (`lib/data/audit/orderFeesPaid.ts`): from the calldata of the transaction
 * that committed the order, since the fee's transfers leave no event. A commit
 * sent to the Core itself paid none. A batched order's fee is read from the
 * transaction that landed its batch, by the order's place among the batch's
 * commits, and is named unread where that transaction is not laid out as this
 * project's relay lays one out. A transaction that cannot be read is named,
 * never shown as no fee.
 */
import { describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeFunctionData, encodePacked, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
    BATCH_LANDING_ABI, BATCH_VERIFIER_ABI, DELEGATION_FRAMEWORK, EV_ORDER_COMMITTED, EXECUTIONS_PARAMETERS, MULTICALL3_ABI, MULTICALL3_ADDRESS,
    orderFee, orderFeeShares, signOrderAllowance, type OrderFeeShare,
} from "@figaro-protocol/sdk";
import type { Unread } from "@figaro-protocol/sdk/derive";

const { CORE, VERIFIER } = vi.hoisted(() => ({
    CORE: "0x00000000000000000000000000000000000000c0",
    VERIFIER: "0x00000000000000000000000000000000000000b7",
}));
const h = vi.hoisted(() => ({
    logs: [] as unknown[],
    tx: (async () => ({})) as (a: { hash: string }) => Promise<unknown>,
    receipt: (async () => ({ logs: [] })) as (a: { hash: string }) => Promise<unknown>,
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: { core: CORE, batchVerifier: VERIFIER },
        batchVerifier: () => VERIFIER,
    }));
vi.mock("@/lib/core/indexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/indexer")>()),
    getAllOrderCommitted: async () => h.logs,
}));
vi.mock("@/lib/core/eventCache", () => ({ openHistoryView: async () => ({ client: { getTransaction: (a: { hash: string }) => h.tx(a), getTransactionReceipt: (a: { hash: string }) => h.receipt(a) } }) }));

import { batchLandings, orderFeeDetails, readOrderFeePaid, readOrderFeesPaid, withOrderFees, type TransactionReader } from "@/lib/data/audit/orderFeesPaid";
import { activeChain } from "@/lib/shared/chains";
import { DESIGNER } from "../support/parties";
import { eventBytes } from "./__fixtures__/coreLogs";
import { FEE_ENFORCER as ENFORCER, FEE_FOUNDER, FEE_SELLER as SELLER } from "../../../test/fixtures/tradeAddresses";

const SENDER = "0x000000000000000000000000000000000000005e" as const;
const DAO = "0x00000000000000000000000000000000000000da" as const;
const hash = (b: string) => `0x${b.repeat(32)}` as `0x${string}`;
/** A bundle that pays 0.0006 and 0.0004 ETH, then makes one call. */
/** A fee's bundle sent to Multicall3: two transfers and the commit, the DAO's transfer allowed to fail or not. */
const bundled = (daoMayFail: boolean) => ({
    from: SENDER,
    to: MULTICALL3_ADDRESS,
    input: encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3Value", args: [[
        { target: DESIGNER, allowFailure: false, value: 600_000_000_000_000n, callData: "0x" },
        { target: DAO, allowFailure: daoMayFail, value: 400_000_000_000_000n, callData: "0x" },
        { target: CORE as `0x${string}`, allowFailure: false, value: 0n, callData: "0x12345678" },
    ]] }),
});
const withFee = bundled(false);
const direct = { from: SENDER, to: CORE, input: "0x12345678" };
/** A client that answers every transaction with `tx`, and `logs` as its receipt's. */
const reading = (tx: unknown, logs: unknown[] = []): TransactionReader =>
    ({ getTransaction: async () => tx, getTransactionReceipt: async () => ({ logs }) }) as unknown as TransactionReader;
const failing = { getTransaction: async () => { throw new Error("rpc"); }, getTransactionReceipt: async () => { throw new Error("rpc"); } } as TransactionReader;

describe("readOrderFeePaid", () => {
    it("reads the payer, the fee and each transfer from a bundle, and nothing from a commit sent to the Core itself", async () => {
        const missing: Unread[] = [];
        const paid = await readOrderFeePaid(reading(withFee), hash("a1"), hash("0a"), missing);
        expect(paid?.payer).toBe(SENDER);
        expect(paid?.fee).toBe(10n ** 15n);
        expect(await readOrderFeePaid(reading(direct), hash("a1"), hash("0a"), missing)).toBeNull();
        expect(missing).toEqual([]);
    });

    it("names a transaction it could not read, and shows no fee for it", async () => {
        const missing: Unread[] = [];
        const paid = await readOrderFeePaid(failing, hash("a1"), hash("0a"), missing);
        expect(paid).toBeNull();
        expect(missing).toEqual([{
            part: `Order fee of order ${hash("0a")}`,
            orderHash: hash("0a"),
            reason: `the read of its commit transaction ${hash("a1")} failed, so no fee is shown; the order may have paid one`,
        }]);
    });

    it("states no fee for a bundle with a transfer allowed to fail, and names it unread with the reason", async () => {
        const missing: Unread[] = [];
        expect(await readOrderFeePaid(reading(bundled(true)), hash("a1"), hash("0a"), missing)).toBeNull();
        expect(missing).toEqual([{
            part: `Order fee of order ${hash("0a")}`,
            orderHash: hash("0a"),
            reason: expect.stringMatching(new RegExp(`allows a transfer to fail.*does not say whether that transfer was paid; the transaction is ${hash("a1")}$`)),
        }]);
    });
});

describe("orderFeeDetails", () => {
    it("states the fee in ETH, who paid it and each transfer, and nothing for a commit that carried none", async () => {
        const paid = await readOrderFeePaid(reading(withFee), hash("a1"), hash("0a"), []);
        const details = orderFeeDetails(paid);
        expect(details.orderFee).toBe("0.001 ETH");
        expect(details.orderFeePaidBy).toBe(SENDER);
        expect(details.orderFeePaidTo.toLowerCase()).toBe(`${DESIGNER} 0.0006 eth; ${DAO} 0.0004 eth`);
        expect(orderFeeDetails(null)).toEqual({});
    });

    it("states the fee in the symbol and the decimals of the chain's own native token", async () => {
        const kept = activeChain.nativeCurrency;
        const chain = activeChain as { nativeCurrency: typeof kept };
        chain.nativeCurrency = { name: "Other", symbol: "OTH", decimals: 15 };
        try {
            expect(orderFeeDetails(await readOrderFeePaid(reading(withFee), hash("a1"), hash("0a"), [])).orderFee).toBe("1 OTH");
        } finally {
            chain.nativeCurrency = kept;
        }
    });
});

/**
 * The transaction that lands a paid batch, built as the relay builds it
 * (`bundle_calldata`, `prover/sequencer/src/payment.rs`): in the operator
 * account's own `execute`, the two hooks around one `redeemDelegations`, three
 * transfers for each order in the order of the commits, and `settleBatch`
 * last.
 */
const OPERATOR = "0x0000000000000000000000000000000000000f0f" as const;
const FOUNDER = getAddress(FEE_FOUNDER);
const MODE_BATCH = `0x01${"00".repeat(31)}` as const;
const MODE_SINGLE = `0x${"00".repeat(32)}` as const;
const BASE_FEE = 1_000_000_007n;
const GAS_SHARE = 500_000n * BASE_FEE;
const buyerA = privateKeyToAccount(`0x${"a1".repeat(32)}`);
const buyerB = privateKeyToAccount(`0x${"b2".repeat(32)}`);
const recipients = { designer: getAddress(DESIGNER), dao: getAddress(DAO), founder: FOUNDER };
const whole = orderFeeShares(orderFee(true, BASE_FEE), recipients);
const joining = orderFeeShares(orderFee(false, BASE_FEE), recipients);
const noDesigner = orderFeeShares(orderFee(true, BASE_FEE), { dao: recipients.dao, founder: FOUNDER });
const transfersOf = (shares: readonly OrderFeeShare[]) => shares.map((s) => ({ to: s.to, value: s.value }));
const LANDED = VERIFIER as `0x${string}`;

interface Charge { orderHash: `0x${string}`; shares: readonly OrderFeeShare[]; buyer: typeof buyerA }

/** The landing transaction of `charges`, each paid by its buyer's delegation
 *  for its shares and a share of the gas, and its receipt's logs: the
 *  verifier's `OrderCommitted` of each, in their order, after a log of
 *  another contract's. An order has three transfers: each role's share, or
 *  zero wei to the DAO in the place of a share of zero wei, which the fee's rule leaves out. */
async function landed(charges: readonly Charge[]) {
    const contexts = await Promise.all(charges.map((c, i) => signOrderAllowance(c.buyer, { operator: OPERATOR, amount: 10n ** 18n, chainId: 31337, expiry: 1_700_003_600, salt: BigInt(i) })));
    const redeem = encodeFunctionData({
        abi: BATCH_LANDING_ABI,
        functionName: "redeemDelegations",
        args: [contexts, charges.map(() => MODE_SINGLE), charges.map((c) => encodePacked(["address", "uint256"], [OPERATOR, c.shares.reduce((sum, s) => sum + s.value, GAS_SHARE)]))],
    });
    const calls = [
        // The reader decodes neither hook: it takes the two calls around the redemption.
        { target: ENFORCER, value: 0n, callData: "0xd3eddcc5" as const },
        { target: DELEGATION_FRAMEWORK.delegationManager, value: 0n, callData: redeem },
        { target: ENFORCER, value: 0n, callData: "0xed463367" as const },
        ...charges.flatMap((c) => (["designer", "dao", "founder"] as const).map((role) => {
            const share = c.shares.find((s) => s.role === role);
            return { target: share?.to ?? recipients.dao, value: share?.value ?? 0n, callData: "0x" as const };
        })),
        { target: LANDED, value: 0n, callData: encodeFunctionData({ abi: BATCH_VERIFIER_ABI, functionName: "settleBatch", args: ["0x01", "0x02", [], { attestations: [] }, "0x03"] }) },
    ];
    const committed = (address: string, c: Charge) => ({
        address,
        ...eventBytes([EV_ORDER_COMMITTED], "OrderCommitted", {
            orderHash: c.orderHash, processId: hash("9d"), buyer: c.buyer.address,
            seller: SELLER, token: DAO, payment: 5n, runningTotal: 5n, checkoutHash: hash("cc"), salt: 1n, commitDeadline: 2n,
        }),
    });
    return {
        tx: { from: OPERATOR, to: OPERATOR, input: encodeFunctionData({ abi: BATCH_LANDING_ABI, functionName: "execute", args: [MODE_BATCH, encodeAbiParameters(EXECUTIONS_PARAMETERS, [calls])] }) },
        logs: [committed(CORE, { orderHash: hash("ee"), shares: [], buyer: buyerB }), ...charges.map((c) => committed(VERIFIER, c))],
    };
}

describe("readOrderFeePaid, of a batched order", () => {
    const A = hash("0a"), B = hash("0b");
    const NOT_LAID_OUT = `the transaction that landed its batch is not laid out as this project's relay lays one out (the operator's call to its own account, a redemption for each order the operator is no party of, three transfers for each order, then settleBatch), so this report reads no fee from it; the transaction is ${hash("c1")}`;
    const read = async (charges: readonly Charge[], orderHash: string) => {
        const { tx, logs } = await landed(charges);
        const missing: Unread[] = [];
        return { paid: await readOrderFeePaid(reading(tx, logs), hash("c1"), orderHash, missing, batchLandings(LANDED)), missing };
    };

    it("reads the one commit of a batch: the fee, the party whose delegation was redeemed, and each transfer, without the gas share", async () => {
        const { paid, missing } = await read([{ orderHash: A, shares: whole, buyer: buyerA }], A);
        expect(paid).toEqual({ payer: buyerA.address, fee: orderFee(true, BASE_FEE), transfers: transfersOf(whole) });
        expect(missing).toEqual([]);
        // The same rows as a direct commit's.
        expect(Object.keys(orderFeeDetails(paid))).toEqual(["orderFee", "orderFeePaidBy", "orderFeePaidTo"]);
        expect(orderFeeDetails(paid).orderFeePaidBy).toBe(buyerA.address);
    });

    it("reads an order whose designer's share was paid to the DAO: the same fee in three transfers, the designer's share and the DAO's own each to the DAO", async () => {
        const { paid, missing } = await read([{ orderHash: A, shares: noDesigner, buyer: buyerA }], A);
        const fee = orderFee(true, BASE_FEE);
        const [designers, daos] = [(fee * 60n) / 100n, (fee * 30n) / 100n];
        expect(paid).toEqual({ payer: buyerA.address, fee, transfers: [
            { to: recipients.dao, value: designers },
            { to: recipients.dao, value: daos },
            { to: FOUNDER, value: fee - designers - daos },
        ] });
        expect(orderFeeDetails(paid).orderFeePaidTo.split("; ").map((row) => row.split(" ")[0])).toEqual([recipients.dao, recipients.dao, FOUNDER]);
        expect(missing).toEqual([]);
    });

    it("reads an order whose fee is one wei: the founder's transfer, the two of zero wei left out", async () => {
        const tiny = orderFeeShares(1n, recipients);
        const { paid, missing } = await read([{ orderHash: A, shares: tiny, buyer: buyerA }], A);
        expect(paid).toEqual({ payer: buyerA.address, fee: 1n, transfers: [{ to: FOUNDER, value: 1n }] });
        expect(missing).toEqual([]);
    });

    it("reads each commit of a batch of several by its place among the verifier's commit events, whoever each share was paid to", async () => {
        const charges = [{ orderHash: A, shares: noDesigner, buyer: buyerA }, { orderHash: B, shares: joining, buyer: buyerB }];
        expect((await read(charges, A)).paid).toEqual({ payer: buyerA.address, fee: orderFee(true, BASE_FEE), transfers: transfersOf(noDesigner) });
        const second = await read(charges, B.toUpperCase().replace("0X", "0x"));
        expect(second.paid).toEqual({ payer: buyerB.address, fee: orderFee(false, BASE_FEE), transfers: transfersOf(joining) });
        expect(second.missing).toEqual([]);
    });

    it("reads one landing transaction once for all the orders of a pass", async () => {
        const { tx, logs } = await landed([{ orderHash: A, shares: whole, buyer: buyerA }, { orderHash: B, shares: joining, buyer: buyerB }]);
        const client = { getTransaction: vi.fn(async () => tx), getTransactionReceipt: vi.fn(async () => ({ logs })) };
        const landings = batchLandings(LANDED);
        for (const order of [A, B, A]) expect(await readOrderFeePaid(client as unknown as TransactionReader, hash("c1"), order, [], landings)).not.toBeNull();
        expect(client.getTransaction).toHaveBeenCalledTimes(1);
        expect(client.getTransactionReceipt).toHaveBeenCalledTimes(1);
    });

    it("names as unread, with the reason, a transaction not laid out as the relay's, and an order the receipt holds no commit event of", async () => {
        const { tx, logs } = await landed([{ orderHash: A, shares: whole, buyer: buyerA }]);
        const missing: Unread[] = [];
        // Another account's call, and a batch of two commits with the transfers of one.
        expect(await readOrderFeePaid(reading({ ...tx, to: SENDER }, logs), hash("c1"), A, missing, batchLandings(LANDED))).toBeNull();
        expect(await readOrderFeePaid(reading(tx, [...logs, { ...logs[1] }]), hash("c1"), A, missing, batchLandings(LANDED))).toBeNull();
        expect(await readOrderFeePaid(reading(tx, logs), hash("c1"), B, missing, batchLandings(LANDED))).toBeNull();
        expect(missing).toEqual([
            { part: `Order fee of order ${A}`, orderHash: A, reason: NOT_LAID_OUT },
            { part: `Order fee of order ${A}`, orderHash: A, reason: NOT_LAID_OUT },
            { part: `Order fee of order ${B}`, orderHash: B, reason: `the receipt of the transaction that landed its batch holds no commit event of this order; the transaction is ${hash("c1")}` },
        ]);
    });

    it("shows no fee, and names nothing, for a batch landed by the settleBatch call alone, which pays none", async () => {
        const { logs } = await landed([{ orderHash: A, shares: whole, buyer: buyerA }]);
        const missing: Unread[] = [];
        expect(await readOrderFeePaid(reading({ from: OPERATOR, to: VERIFIER, input: "0x12345678" }, logs), hash("c1"), A, missing, batchLandings(LANDED))).toBeNull();
        expect(missing).toEqual([]);
    });

    it("names a landing transaction or a receipt it could not read", async () => {
        const missing: Unread[] = [];
        expect(await readOrderFeePaid(failing, hash("c1"), A, missing, batchLandings(LANDED))).toBeNull();
        expect(missing[0].reason).toBe(`the read of its commit transaction ${hash("c1")} failed, so no fee is shown; the order may have paid one`);
    });
});

describe("readOrderFeesPaid", () => {
    const A = hash("0a"), B = hash("0b"), C = hash("0c"), D = hash("0d"), E = hash("0e");
    it("reads each direct commit's transaction and each batched order's landing transaction, and skips an order with no commit log", async () => {
        const batch = await landed([{ orderHash: C, shares: whole, buyer: buyerA }, { orderHash: E, shares: joining, buyer: buyerB }]);
        h.logs = [
            { address: CORE, transactionHash: hash("a1"), args: { orderHash: A } },
            { address: CORE, transactionHash: hash("b1"), args: { orderHash: B } },
            { address: VERIFIER, transactionHash: hash("c1"), args: { orderHash: C } },
            { address: VERIFIER, transactionHash: hash("c1"), args: { orderHash: E } },
        ];
        h.tx = async ({ hash: tx }) => (tx === hash("a1") ? withFee : tx === hash("c1") ? batch.tx : direct);
        h.receipt = async () => ({ logs: batch.logs });
        const read = await readOrderFeesPaid(31337, [A.toUpperCase().replace("0X", "0x"), B, C, D, E]);
        expect([...read.byOrder.keys()]).toEqual([A, C, E]);
        expect(read.byOrder.get(A)?.fee).toBe(10n ** 15n);
        expect(read.byOrder.get(E)).toEqual({ payer: buyerB.address, fee: orderFee(false, BASE_FEE), transfers: transfersOf(joining) });
        expect(read.missing).toEqual([]);
        const orders = withOrderFees([{ orderHash: A, n: 1 }, { orderHash: B, n: 2 }, { orderHash: C, n: 3 }], read.byOrder);
        expect(orders).toEqual([
            { orderHash: A, n: 1, orderFee: { payer: SENDER, amount: 10n ** 15n } },
            { orderHash: B, n: 2 },
            { orderHash: C, n: 3, orderFee: { payer: buyerA.address, amount: orderFee(true, BASE_FEE) } },
        ]);
    });
});
