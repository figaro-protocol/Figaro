import { describe, it, expect } from "vitest";
import {
    FINANCIAL_STATEMENT_LEGEND,
    projectAllFinancialStatements,
    projectFinancialStatements,
    type FinancialStatements,
    type StatementOrder,
} from "../src/derive/statements.js";
import { calculateBonds, calculateResolution } from "../src/bonds.js";
import { OrderState } from "../src/types.js";
import { upperHex } from "./hex.js";

const BUYER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SELLER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SELLER2 = "0xdddddddddddddddddddddddddddddddddddddddd";
const TOKEN = "0xcccccccccccccccccccccccccccccccccccccccc";

function order(o: Partial<StatementOrder>): StatementOrder {
    return { orderHash: "0x01", buyer: BUYER, seller: SELLER, token: TOKEN, payment: 100n, runningTotal: 100n, state: OrderState.Active, ...o };
}

/** One process: a buyer, two sellers, payments 100 and 150. */
const processA = (state: OrderState) => [
    order({ orderHash: "0xa1", state }),
    order({ orderHash: "0xa2", seller: SELLER2, payment: 150n, runningTotal: 250n, state }),
];
/** A second process in which SELLER buys from SELLER2. */
const processB = (state: OrderState) => [
    order({ orderHash: "0xb1", buyer: SELLER, seller: SELLER2, payment: 40n, runningTotal: 40n, state }),
];

const row = (s: FinancialStatements, token: string, key: keyof typeof FINANCIAL_STATEMENT_LEGEND) => {
    const t = s.byToken.find((x) => x.token === token);
    return [...(t?.balanceSheet ?? []), ...(t?.incomeStatement ?? [])].find((r) => r.key === key)?.value;
};

/** The scopes the statements below are drawn over. */
const PROCESS_SCOPE = { kind: "process", processId: "0xP" } as const;
const SELLER_WALLET = { kind: "wallet", wallet: SELLER } as const;
const BUYER_WALLET = { kind: "wallet", wallet: BUYER } as const;

describe("projectFinancialStatements: the process scope is the process's own ledger", () => {
    it("holds every open bond against the buyer's and the sellers' claims", () => {
        const s = projectFinancialStatements(processA(OrderState.Active), PROCESS_SCOPE);
        expect(row(s, TOKEN, "Buyer's claim (Σ2P)")).toBe(2n * 100n + 2n * 150n);
        expect(row(s, TOKEN, "Sellers' claims (Σ2G)")).toBe(2n * 100n + 2n * 250n);
        expect(row(s, TOKEN, "Balance held (Σ2P + Σ2G)")).toBe(500n + 700n);
        expect(row(s, TOKEN, "Payment payable to sellers")).toBe(0n);
        expect(s.cashFlow.map((c) => c.kind)).toEqual([
            "commit-buyer-deposit", "commit-seller-deposit", "commit-buyer-deposit", "commit-seller-deposit",
        ]);
    });

    it("pays out what the Core's arithmetic gives at resolution", () => {
        const s = projectFinancialStatements(processA(OrderState.Resolved), PROCESS_SCOPE);
        const b = calculateBonds(250n, 150n);
        const r = calculateResolution(150n, b.sellerBond, b.buyerBond);
        const payout = s.cashFlow.find((c) => c.orderHash === "0xa2" && c.kind === "resolve-seller-payout");
        expect(payout?.amount).toBe(r.sellerPayout);
        expect(row(s, TOKEN, "Balance held (Σ2P + Σ2G)")).toBe(0n);
    });

    it("explains exactly the labels it emits, and none when it emits none", () => {
        const s = projectFinancialStatements(processA(OrderState.Resolved), PROCESS_SCOPE);
        const emitted = new Set([
            ...s.byToken.flatMap((t) => [...t.balanceSheet, ...t.incomeStatement].map((r) => r.key)),
            ...s.cashFlow.map((c) => c.kind),
        ]);
        expect(new Set(s.legend.map((l) => l.key))).toEqual(emitted);
        expect(projectFinancialStatements([], PROCESS_SCOPE).legend).toEqual([]);
    });
});

describe("projectFinancialStatements: a resolved process whose order's own event was not read", () => {
    const orders = processA(OrderState.Active).map((o) => ({ ...o, processResolved: true }));

    it("holds no bond and states what resolution paid, as for an order read resolved, in every scope", () => {
        const all = projectAllFinancialStatements(orders, PROCESS_SCOPE.processId);
        const read = projectAllFinancialStatements(processA(OrderState.Resolved), PROCESS_SCOPE.processId);
        // The figures are the same; the one difference is the event that was not read, named beside them.
        expect(all.map((s) => ({ ...s, unread: [] }))).toEqual(read);
        expect(all.map((s) => s.unread.map((u) => u.orderHash))).toEqual([["0xa1"], ["0xa2"], ["0xa1", "0xa2"]]);
        expect(row(all[0], TOKEN, "Payments received (ΣP resolved)")).toBe(100n);
        expect(row(all[2], TOKEN, "Balance held (Σ2P + Σ2G)")).toBe(0n);
    });

    it("lists nothing unread for an open order or for one read resolved", () => {
        for (const state of [OrderState.Active, OrderState.Resolved]) {
            expect(projectFinancialStatements(processA(state), PROCESS_SCOPE).unread).toEqual([]);
        }
    });

    it("states an observed payout that differs from the Core's arithmetic, and lists the order", () => {
        const odd = processA(OrderState.Resolved).map((o) => (o.orderHash === "0xa2" ? { ...o, sellerPayout: 640n } : o));
        const [first, second, whole] = projectAllFinancialStatements(odd, PROCESS_SCOPE.processId);
        expect(row(second, TOKEN, "Payments received (ΣP resolved)")).toBe(140n);
        expect([first, second, whole].map((s) => s.payoutMismatches)).toEqual([[], ["0xa2"], ["0xa2"]]);
    });
});

describe("projectFinancialStatements: a seller's scope holds only that seller's position", () => {
    it("leaves out the buyer's legs and the other seller's orders", () => {
        const s = projectFinancialStatements(processA(OrderState.Resolved), { kind: "seller", seller: SELLER2 });
        expect(row(s, TOKEN, "Payments received (ΣP resolved)")).toBe(150n);
        expect(s.cashFlow.every((c) => c.party === SELLER2)).toBe(true);
        expect(s.cashFlow.some((c) => c.kind === "commit-buyer-deposit")).toBe(false);
    });

    it("projectAllFinancialStatements gives one per seller and one for the process", () => {
        const all = projectAllFinancialStatements(processA(OrderState.Active), "0xP");
        expect(all.map((s) => s.scope.kind)).toEqual(["seller", "seller", "process"]);
    });
});

describe("projectFinancialStatements: the wallet scope", () => {
    it("over two processes equals the sum of the wallet's statements of each", () => {
        for (const state of [OrderState.Active, OrderState.Resolved]) {
            const both = projectFinancialStatements([...processA(state), ...processB(state)], SELLER_WALLET);
            const a = projectFinancialStatements(processA(state), SELLER_WALLET);
            const b = projectFinancialStatements(processB(state), SELLER_WALLET);
            for (const key of Object.keys(FINANCIAL_STATEMENT_LEGEND) as (keyof typeof FINANCIAL_STATEMENT_LEGEND)[]) {
                const sum = (row(a, TOKEN, key) ?? 0n) + (row(b, TOKEN, key) ?? 0n);
                expect(row(both, TOKEN, key) ?? 0n, key).toBe(sum);
            }
            expect(both.cashFlow).toEqual([...a.cashFlow, ...b.cashFlow]);
        }
    });

    it("its seller side equals the seller scope over the same orders", () => {
        const orders = [...processA(OrderState.Resolved), ...processB(OrderState.Resolved)];
        const asWallet = projectFinancialStatements(orders, SELLER_WALLET);
        const asSeller = projectFinancialStatements(orders, { kind: "seller", seller: SELLER });
        expect(row(asWallet, TOKEN, "Payments received (ΣP resolved)")).toBe(row(asSeller, TOKEN, "Payments received (ΣP resolved)"));
        expect(row(asWallet, TOKEN, "Own bonds held by the Core (Σ2G)")).toBe(row(asSeller, TOKEN, "Own bonds held by the Core (Σ2G)"));
    });

    it("counts the buyer side: its open bonds and the payments it paid", () => {
        const open = projectFinancialStatements(processB(OrderState.Active), SELLER_WALLET);
        expect(row(open, TOKEN, "Own bonds as buyer held by the Core (Σ2P)")).toBe(80n);
        const resolved = projectFinancialStatements(processB(OrderState.Resolved), SELLER_WALLET);
        expect(row(resolved, TOKEN, "Payments paid (ΣP resolved)")).toBe(40n);
        expect(row(resolved, TOKEN, "Own bonds as buyer held by the Core (Σ2P)")).toBe(0n);
    });

    it("compares the wallet without regard to case", () => {
        const s = projectFinancialStatements(processB(OrderState.Resolved), { kind: "wallet", wallet: upperHex(SELLER) });
        expect(row(s, TOKEN, "Payments paid (ΣP resolved)")).toBe(40n);
    });

    it("never sums two tokens", () => {
        const other = "0x9999999999999999999999999999999999999999";
        const s = projectFinancialStatements(
            [...processB(OrderState.Resolved), order({ orderHash: "0xc1", buyer: SELLER, token: other, payment: 7n, runningTotal: 7n, state: OrderState.Resolved })],
            SELLER_WALLET,
        );
        expect(row(s, TOKEN, "Payments paid (ΣP resolved)")).toBe(40n);
        expect(row(s, other, "Payments paid (ΣP resolved)")).toBe(7n);
    });
});

describe("projectFinancialStatements: the edges of each check", () => {
    it("a seller's scope is empty over orders it only buys in, and holds no token it has no order in", () => {
        const s = projectFinancialStatements(processB(OrderState.Resolved), { kind: "seller", seller: SELLER });
        expect(s.cashFlow).toEqual([]);
        expect(s.byToken).toEqual([]);
        expect(s.legend).toEqual([]);
    });

    it("a seller's scope leaves out the orders of a seller whose address sorts after its own", () => {
        const s = projectFinancialStatements(processA(OrderState.Resolved), { kind: "seller", seller: SELLER });
        expect(s.cashFlow.map((c) => [c.kind, c.orderHash, c.party, c.amount])).toEqual([
            ["commit-seller-deposit", "0xa1", SELLER, 200n],
            ["resolve-seller-payout", "0xa1", SELLER, 300n],
        ]);
        expect(s.byToken).toEqual([{
            token: TOKEN,
            balanceSheet: [{ key: "Own bonds held by the Core (Σ2G)", value: 0n }],
            incomeStatement: [{ key: "Payments received (ΣP resolved)", value: 100n }],
        }]);
    });

    it("a wallet's scope counts the buyer side only where the wallet is the buyer, whichever address sorts first", () => {
        // The buyer of process A sorts before the wallet.
        const a = projectFinancialStatements(processA(OrderState.Active), SELLER_WALLET);
        expect(a.cashFlow.map((c) => [c.kind, c.orderHash])).toEqual([["commit-seller-deposit", "0xa1"]]);
        expect(row(a, TOKEN, "Own bonds as buyer held by the Core (Σ2P)")).toBe(0n);
        // A buyer that sorts after the wallet.
        const later = projectFinancialStatements([order({ orderHash: "0xd1", buyer: SELLER2, state: OrderState.Active })], SELLER_WALLET);
        expect(later.cashFlow.map((c) => [c.kind, c.orderHash])).toEqual([["commit-seller-deposit", "0xd1"]]);
    });

    it("a wallet's scope counts the seller side only where the wallet is the seller", () => {
        const s = projectFinancialStatements(processB(OrderState.Active), SELLER_WALLET);
        expect(s.cashFlow.map((c) => [c.kind, c.party, c.amount])).toEqual([["commit-buyer-deposit", SELLER, 80n]]);
        expect(row(s, TOKEN, "Own bonds held by the Core (Σ2G)")).toBe(0n);
    });

    it("refunds the buyer its bond less the payment", () => {
        const s = projectFinancialStatements(processA(OrderState.Resolved), PROCESS_SCOPE);
        expect(s.cashFlow.filter((c) => c.kind === "resolve-buyer-refund").map((c) => [c.orderHash, c.amount])).toEqual([["0xa1", 100n], ["0xa2", 150n]]);
    });

    it("projectAllFinancialStatements names a seller of two orders once", () => {
        const orders = [...processA(OrderState.Active), order({ orderHash: "0xa3", payment: 10n, runningTotal: 260n })];
        expect(projectAllFinancialStatements(orders, "0xP").map((s) => s.scope)).toEqual([
            { kind: "seller", seller: SELLER }, { kind: "seller", seller: SELLER2 }, PROCESS_SCOPE,
        ]);
    });
});

describe("projectFinancialStatements: the order fee, in ETH and apart from every token", () => {
    const FEE = 162_000_000_000_000n;
    /** The buyer sent the first commit and the second seller its own. */
    const paid = () => [
        order({ orderHash: "0xa1", orderFee: { payer: BUYER, amount: FEE } }),
        order({ orderHash: "0xa2", seller: SELLER2, payment: 150n, runningTotal: 250n, orderFee: { payer: upperHex(SELLER2), amount: FEE / 2n } }),
    ];

    it("counts a fee to the account that paid it, whichever side of the order it holds", () => {
        const buyer = projectFinancialStatements(paid(), BUYER_WALLET);
        expect(buyer.native).toEqual([{ key: "Order fees paid (Σ, wei of ETH)", value: FEE }]);
        const seller2 = projectFinancialStatements(paid(), { kind: "seller", seller: SELLER2 });
        expect(seller2.native).toEqual([{ key: "Order fees paid (Σ, wei of ETH)", value: FEE / 2n }]);
        expect(seller2.cashFlow.filter((c) => c.kind === "commit-order-fee").map((c) => [c.orderHash, c.amount])).toEqual([["0xa2", FEE / 2n]]);
        // The first seller sent no commit: it paid no fee.
        const seller = projectFinancialStatements(paid(), { kind: "seller", seller: SELLER });
        expect(seller.native).toEqual([]);
        expect(seller.cashFlow.some((c) => c.kind === "commit-order-fee")).toBe(false);
    });

    it("lists every fee's leg in the process scope and gives the process no row: the Core holds no ETH", () => {
        const s = projectFinancialStatements(paid(), PROCESS_SCOPE);
        expect(s.native).toEqual([]);
        expect(s.cashFlow.filter((c) => c.kind === "commit-order-fee").map((c) => [c.party, c.amount])).toEqual([[BUYER, FEE], [paid()[1].orderFee!.payer, FEE / 2n]]);
        expect(row(s, TOKEN, "Balance held (Σ2P + Σ2G)")).toBe(500n + 700n);
    });

    it("leaves every token's figures as they are without it, and explains the labels it adds", () => {
        const withFee = projectFinancialStatements(paid(), BUYER_WALLET);
        const without = projectFinancialStatements(processA(OrderState.Active), BUYER_WALLET);
        expect(withFee.byToken).toEqual(without.byToken);
        expect(without.native).toEqual([]);
        expect(withFee.legend.map((l) => l.key)).toEqual(expect.arrayContaining(["Order fees paid (Σ, wei of ETH)", "commit-order-fee"]));
        expect(without.legend.some((l) => l.key === "commit-order-fee")).toBe(false);
    });

    it("shows no row and no leg for a fee of zero or an order whose fee was not read", () => {
        const s = projectFinancialStatements([order({ orderFee: { payer: BUYER, amount: 0n } }), order({ orderHash: "0x02" })], BUYER_WALLET);
        expect(s.native).toEqual([]);
        expect(s.cashFlow.some((c) => c.kind === "commit-order-fee")).toBe(false);
    });
});
