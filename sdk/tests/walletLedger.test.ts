import { describe, it, expect } from "vitest";
import { commitOrder, projectProcessGraph, projectResolutionGraph } from "../src/derive/index.js";
import { walletLedger } from "../src/derive/ledger.js";
import { projectFinancialStatements } from "../src/derive/statements.js";
import type { ReadScope } from "../src/derive/scope.js";
import { calculateBonds, calculateResolution } from "../src/bonds.js";
import type { CoreEvents } from "../src/state.js";
import { madeUpCommitted } from "./coreLogs.js";
import type { Hex, Address, OrderCommittedEvent } from "../src/types.js";
import { BUYER, SELLER, SELLER2, TOKEN, TOKEN2, CHAIN_ID } from "./parties.js";

const PID = `0x${"01".repeat(32)}` as Hex;
const PID2 = `0x${"11".repeat(32)}` as Hex;
const O1 = `0x${"02".repeat(32)}` as Hex;
const O2 = `0x${"03".repeat(32)}` as Hex;
const O3 = `0x${"04".repeat(32)}` as Hex;

const SCOPE: ReadScope = {
    chainId: CHAIN_ID,
    endpoint: "http://127.0.0.1:8545",
    fromBlock: 0n,
    toBlock: 10n,
    contracts: ["0x1111111111111111111111111111111111111111" as Address, "0x2222222222222222222222222222222222222222" as Address],
};

function commit(o: Partial<OrderCommittedEvent>): OrderCommittedEvent {
    return madeUpCommitted({
        orderHash: O1, processId: PID, payment: 100n, runningTotal: 100n, checkoutHash: `0x${"5c".repeat(32)}` as Hex, ...o,
    });
}

/** One buyer and two sellers in one resolved process, with the payouts the
 *  Core's arithmetic gives, and one open process in another token. */
function events(): CoreEvents {
    return {
        orderCommitted: [
            commit({}),
            commit({ orderHash: O2, seller: SELLER2, payment: 150n, runningTotal: 250n, blockNumber: 2 }),
            commit({ orderHash: O3, processId: PID2, token: TOKEN2, payment: 40n, runningTotal: 40n, blockNumber: 3 }),
        ],
        orderResolved: [
            { orderHash: O1, processId: PID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 5 },
            { orderHash: O2, processId: PID, sellerPayout: 650n, buyerPayout: 150n, blockNumber: 5 },
        ],
        processResolved: [{ processId: PID, buyer: BUYER, orderCount: 2n, blockNumber: 5 }],
    };
}

/** The Core's arithmetic for one side of one order. */
function core(payment: bigint, runningTotal: bigint, side: "buyer" | "seller") {
    const b = calculateBonds(runningTotal, payment);
    const r = calculateResolution(payment, b.sellerBond, b.buyerBond);
    return side === "buyer" ? { locked: b.buyerBond, payout: r.buyerPayout } : { locked: b.sellerBond, payout: r.sellerPayout };
}

describe("walletLedger", () => {
    it("carries the scope it was read in, and the protocol-enforced label", () => {
        const ledger = walletLedger(projectResolutionGraph(events()), BUYER, SCOPE);
        expect(ledger.scope).toBe(SCOPE);
        expect(ledger.boundary).toBe("protocol-enforced");
    });

    it("matches the Core's arithmetic per order, for the buyer and each seller", () => {
        const graph = projectResolutionGraph(events());
        const fixture: Array<[Address, Hex, bigint, bigint, "buyer" | "seller"]> = [
            [BUYER, O1, 100n, 100n, "buyer"],
            [BUYER, O2, 150n, 250n, "buyer"],
            [SELLER, O1, 100n, 100n, "seller"],
            [SELLER2, O2, 150n, 250n, "seller"],
        ];
        for (const [wallet, orderHash, payment, runningTotal, side] of fixture) {
            const row = walletLedger(graph, wallet, SCOPE).orders.find((o) => o.orderHash === orderHash && o.side === side)!;
            const expected = core(payment, runningTotal, side);
            expect(row.locked).toBe(expected.locked);
            expect(row.corePayout).toBe(expected.payout);
            expect(row.observedPayout).toBe(expected.payout);
            expect(row.open).toBe(false);
        }
    });

    it("sums per token and side: the buyer pays the payments, each seller receives its own, every bond comes back", () => {
        const graph = projectResolutionGraph(events());
        const buyer = walletLedger(graph, BUYER, SCOPE);
        expect(buyer.byToken.get(TOKEN.toLowerCase())!.buyer).toEqual({ locked: 500n, paid: 250n, received: 0n, refunded: 250n, stillLocked: 0n });
        // The open process in another token: never summed with the first.
        expect(buyer.byToken.get(TOKEN2)!.buyer).toEqual({ locked: 80n, paid: 0n, received: 0n, refunded: 0n, stillLocked: 80n });
        expect(buyer.payoutMismatches).toEqual([]);
        expect(buyer.unread).toEqual([]);
        // What the buyer locked and did not pay is what came back, per token.
        const t = buyer.byToken.get(TOKEN.toLowerCase())!.buyer;
        expect(t.locked - t.paid - t.stillLocked).toBe(t.refunded);

        const seller2 = walletLedger(graph, SELLER2, SCOPE).byToken.get(TOKEN.toLowerCase())!.seller;
        expect(seller2).toEqual({ locked: 500n, paid: 0n, received: 150n, refunded: 500n, stillLocked: 0n });
    });

    it("lists an observed payout that differs from the Core's arithmetic, and sums what was observed", () => {
        const mutated = events();
        mutated.orderResolved[1] = { ...mutated.orderResolved[1], sellerPayout: 640n };
        const ledger = walletLedger(projectResolutionGraph(mutated), SELLER2, SCOPE);
        expect(ledger.payoutMismatches).toEqual([O2]);
        expect(ledger.byToken.get(TOKEN.toLowerCase())!.seller.received).toBe(140n);
    });

    it("counts an order of a resolved process as paid by the Core's arithmetic where its OrderResolved was not read, and says the event is missing", () => {
        const partial = events();
        partial.orderResolved = partial.orderResolved.slice(0, 1);
        const ledger = walletLedger(projectResolutionGraph(partial), SELLER2, SCOPE);
        expect(ledger.unread).toEqual([expect.objectContaining({ orderHash: O2 })]);
        expect(ledger.payoutMismatches).toEqual([]);
        // No payout was observed, and the totals are those of the whole read.
        expect(ledger.orders.map((o) => o.observedPayout)).toEqual([null]);
        expect(ledger.byToken).toEqual(walletLedger(projectResolutionGraph(events()), SELLER2, SCOPE).byToken);
        expect(ledger.byToken.get(TOKEN.toLowerCase())!.seller).toEqual({ locked: 500n, paid: 0n, received: 150n, refunded: 500n, stillLocked: 0n });
    });

    it("counts a process as resolved and paid where only an order's event was read, and names the process's own event missing once", () => {
        const proved = { ...events(), processResolved: [] };
        const ledger = walletLedger(projectResolutionGraph(proved), BUYER, SCOPE);
        expect(ledger.unread).toEqual([
            { part: `the resolution of process ${PID}`, reason: "its ProcessResolved event is not in the logs read" },
        ]);
        expect(ledger.byToken).toEqual(walletLedger(projectResolutionGraph(events()), BUYER, SCOPE).byToken);
    });

    it("gives a wallet on both sides of one order a row for each side", () => {
        const self: CoreEvents = { orderCommitted: [commit({ seller: BUYER })], orderResolved: [], processResolved: [] };
        const ledger = walletLedger(projectResolutionGraph(self), BUYER, SCOPE);
        expect(ledger.orders.map((o) => o.side)).toEqual(["buyer", "seller"]);
        expect(ledger.byToken.get(TOKEN.toLowerCase())!.buyer.stillLocked).toBe(200n);
        expect(ledger.byToken.get(TOKEN.toLowerCase())!.seller.stillLocked).toBe(200n);
    });

    it("is empty for a wallet with no order", () => {
        const ledger = walletLedger(projectResolutionGraph(events()), "0x9999999999999999999999999999999999999999" as Address, SCOPE);
        expect(ledger.orders).toEqual([]);
        expect(ledger.byToken.size).toBe(0);
    });
});

describe("walletLedger and the wallet's financial statements, over the same events", () => {
    const read = events();
    const [first, second] = read.orderResolved;
    const cases: [string, CoreEvents][] = [
        ["every event read", read],
        ["an order's OrderResolved not read in a resolved process", { ...read, orderResolved: [first] }],
        ["one order's event read and neither the other's nor the process's", { ...read, orderResolved: [first], processResolved: [] }],
        ["payouts that differ from the Core's arithmetic", { ...read, orderResolved: [first, { ...second, sellerPayout: 640n, buyerPayout: 140n }] }],
        ["a payout below the bond", { ...read, orderResolved: [first, { ...second, sellerPayout: 480n }] }],
    ];
    it.each(cases)("state the same figures: %s", (_name, log) => {
        const orders = [...projectProcessGraph(log).processes.values()].flatMap((p) => commitOrder(p));
        for (const wallet of [BUYER, SELLER, SELLER2]) {
            const ledger = walletLedger(projectResolutionGraph(log), wallet, SCOPE);
            const statements = projectFinancialStatements(orders, { kind: "wallet", wallet });
            expect(statements.byToken.map((t) => t.token).sort()).toEqual([...ledger.byToken.keys()].sort());
            for (const t of statements.byToken) {
                const rows = Object.fromEntries([...t.balanceSheet, ...t.incomeStatement].map((r) => [r.key, r.value]));
                const { buyer, seller } = ledger.byToken.get(t.token)!;
                expect(rows).toEqual({
                    "Own bonds held by the Core (Σ2G)": seller.stillLocked,
                    "Own bonds as buyer held by the Core (Σ2P)": buyer.stillLocked,
                    "Payments received (ΣP resolved)": seller.received,
                    "Payments paid (ΣP resolved)": buyer.paid,
                });
            }
            // What came back to the wallet is the payout the event carries, or the Core's where the event was not read.
            const back = (kind: string) => statements.cashFlow.filter((c) => c.kind === kind).map((c) => [c.orderHash, c.amount]);
            const observed = (side: string) => ledger.orders.filter((o) => o.side === side && !o.open).map((o) => [o.orderHash, o.observedPayout ?? o.corePayout]);
            expect(back("resolve-buyer-refund")).toEqual(observed("buyer"));
            expect(back("resolve-seller-payout")).toEqual(observed("seller"));
            expect(statements.unread).toEqual(ledger.unread);
            expect(statements.payoutMismatches).toEqual(ledger.payoutMismatches);
        }
    });
});

describe("walletLedger — the edges of each check", () => {
    it("is empty for a wallet whose address sorts after every party's", () => {
        const ledger = walletLedger(projectResolutionGraph(events()), "0xffffffffffffffffffffffffffffffffffffffff" as Address, SCOPE);
        expect(ledger.orders).toEqual([]);
        expect(ledger.byToken.size).toBe(0);
    });

    it("lists an observed payout above the Core's arithmetic, and sums what was observed beyond the bond", () => {
        const above = events();
        above.orderResolved[0] = { ...above.orderResolved[0], sellerPayout: 500n };
        const ledger = walletLedger(projectResolutionGraph(above), SELLER, SCOPE);
        expect(ledger.payoutMismatches).toEqual([O1]);
        expect(ledger.byToken.get(TOKEN.toLowerCase())!.seller).toEqual({ locked: 200n, paid: 0n, received: 300n, refunded: 200n, stillLocked: 0n });
    });

    it("reads an observed payout of zero as a payout, never as one not read", () => {
        const zero = events();
        zero.orderResolved[0] = { ...zero.orderResolved[0], sellerPayout: 0n, buyerPayout: 0n };
        const graph = projectResolutionGraph(zero);
        const seller = walletLedger(graph, SELLER, SCOPE);
        expect(seller.orders[0].observedPayout).toBe(0n);
        expect(seller.payoutMismatches).toEqual([O1]);
        expect(seller.byToken.get(TOKEN.toLowerCase())!.seller).toEqual({ locked: 200n, paid: 0n, received: 0n, refunded: 0n, stillLocked: 0n });
        const buyer = walletLedger(graph, BUYER, SCOPE);
        expect(buyer.payoutMismatches).toEqual([O1]);
        // The first order's whole bond of 200 is paid away; the second pays its 150.
        expect(buyer.byToken.get(TOKEN.toLowerCase())!.buyer).toEqual({ locked: 500n, paid: 350n, received: 0n, refunded: 150n, stillLocked: 0n });
    });
});
