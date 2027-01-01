/**
 * @figaro-protocol/sdk/derive — Financial statements from commit and resolution
 *
 * The balance sheet, the income statement and the cash flow of a set of
 * orders, derived from the commit and resolution events alone. A pure fold:
 * each side of each order is read by `sidePosition` (`position.ts`), which a
 * wallet's ledger sums too, so the two state the same figures, and a stranger
 * with the same events gets the same statements. An order of a resolved
 * process counts as resolved and paid, whether or not its own `OrderResolved`
 * was read; a missing one is listed in `unread`, as an incomplete read.
 * Amounts are kept per token and never summed across tokens.
 *
 * Three scopes:
 * - "process": the process's own ledger. The balance the Core holds for its
 *   open orders equals the buyer's and the sellers' claims at every block, so
 *   it carries no equity and no income statement. Its cash flow has every leg.
 * - "seller": one seller's position. Its bonds the Core holds and the payments
 *   it received; its cash flow has only its own legs.
 * - "wallet": one wallet's position across every order it holds a side of,
 *   in any process: the seller's rows, and the buyer's bonds held and
 *   payments paid. The statements of a wallet over two processes are the sum
 *   of its statements over each.
 *
 * The order fee is the one figure that is not the Core's: ETH a party paid
 * for a commit, in the transaction that committed the order
 * (`docs/DESIGN_DECISIONS.md` § 62). It leaves no
 * event, so the reader takes it from the transaction that committed the
 * order (`orderFeePaidIn`; for a batched order `batchOrderFeesPaidIn`) and
 * hands it in with the order. It is counted to whoever
 * paid it, in wei of ETH, apart from every token.
 *
 * What a payment means in a party's own books is that party's accountant's
 * judgment; the labels name what the mechanism did, never revenue or expense.
 */

import { zeroAddress } from "viem";
import { missingResolution, sidePosition, type PositionOrder } from "./position.js";
import type { Unread } from "./scope.js";

/**
 * What every label the statements emit means: the row keys of each statement
 * and the cash-flow kinds. A label without an entry here does not type-check.
 * P is an order's payment, G its running total; Σ sums over the orders in scope.
 */
export const FINANCIAL_STATEMENT_LEGEND = {
    "Balance held (Σ2P + Σ2G)": "The tokens the Core holds for this process's open orders: the buyer's bonds and the sellers' bonds, summed. It equals the claims against it at every block, so the process carries no equity.",
    "Buyer's claim (Σ2P)": "The buyer's bonds on open orders: twice each payment, summed. At resolution P of each is paid to the order's seller and the other P is refunded to the buyer.",
    "Sellers' claims (Σ2G)": "The sellers' bonds on open orders: twice each order's running total, summed. Each is refunded whole at resolution.",
    "Payment payable to sellers": "Payments that have passed from the buyer's claim to a seller and are not yet paid. A payment passes at resolution and is paid in the same transaction, so this stands at zero at every block.",
    "Own bonds held by the Core (Σ2G)": "This seller's bonds on its open orders: twice each order's running total, summed. They remain the seller's own and are refunded whole at resolution.",
    "Own bonds as buyer held by the Core (Σ2P)": "This wallet's bonds as buyer on its open orders: twice each payment, summed. At resolution P of each is paid to the order's seller and the other P is refunded.",
    "Payments received (ΣP resolved)": "The payments of this seller's resolved orders, received at resolution. The mechanism counts them as received; whether they are revenue is decided in the seller's own accounts.",
    "Payments paid (ΣP resolved)": "The payments of this wallet's resolved orders as buyer, paid at resolution out of its bond. Whether they are an expense is decided in the wallet's own accounts.",
    "Order fees paid (Σ, wei of ETH)": "The order fees this account paid for the commits of its orders: ETH out of its own wallet for the designer, the DAO and the founder, sent in the commit's own transaction or drawn by a relay's operator in the one that landed its batch, outside the Core. Whether they are an expense is decided in the account's own books.",
    "commit-order-fee": "Cash flow: the order fee the account paid for the commit, in the transaction that committed the order, in wei of ETH, not in the process's token. It never enters the Core.",
    "commit-buyer-deposit": "Cash flow: the buyer's bond moving into the Core at commit (2P).",
    "commit-seller-deposit": "Cash flow: the seller's bond moving into the Core at commit (2G).",
    "resolve-buyer-refund": "Cash flow: the buyer's bond refunded at resolution, less the payment (2P − P).",
    "resolve-seller-payout": "Cash flow: the seller's bond refunded whole at resolution, plus the payment (2G + P).",
} as const satisfies Record<string, string>;

/** A label the statements emit: a key of `FINANCIAL_STATEMENT_LEGEND`. */
export type FinancialStatementLabel = keyof typeof FINANCIAL_STATEMENT_LEGEND;

/** The fields of an order the statements read. The SDK's `Order` has them,
 *  and so does any reader's own projection of the commit events. */
export interface StatementOrder extends PositionOrder {
    buyer: string;
    seller: string;
    /** The order's token; an order with none is filed under the zero address. */
    token?: string;
    /** The order fee paid with this order's commit and who paid it, as read
     *  from the transaction that committed it (`orderFeePaidIn`,
     *  `batchOrderFeesPaidIn`). Absent where the reader did not read it, or
     *  the commit carried none. */
    orderFee?: { payer: string; amount: bigint };
}

/** Whose statements: a process, one seller of it, or one wallet anywhere. */
export type StatementScope =
    | { kind: "process"; processId: string }
    | { kind: "seller"; seller: string }
    | { kind: "wallet"; wallet: string };

/** One row of a statement. */
export interface StatementRow {
    key: FinancialStatementLabel;
    value: bigint;
}

/** One token's statements. */
export interface TokenStatements {
    /** The token address, lowercased. */
    token: string;
    balanceSheet: StatementRow[];
    /** Empty in the process scope, which has no income of its own. */
    incomeStatement: StatementRow[];
}

/** One leg of the cash flow: a bond moving in at commit, or out at resolution. */
export interface CashFlowEntry {
    kind: FinancialStatementLabel;
    orderHash: string;
    party: string;
    amount: bigint;
}

/** The statements of one scope. */
export interface FinancialStatements {
    boundary: "protocol-enforced";
    scope: StatementScope;
    /** Per token, in the order the tokens first appear. */
    byToken: TokenStatements[];
    /** The order fees the subject paid, in wei of ETH: one row in the seller
     *  and wallet scopes when the subject paid any, and none in the process
     *  scope, whose ledger is the Core's and holds no ETH. */
    native: StatementRow[];
    /** Every leg in scope, in the order of the orders given. An order fee's
     *  leg is in wei of ETH; every other leg is in the order's token. */
    cashFlow: CashFlowEntry[];
    /** The orders in scope whose observed payout differs from the Core's
     *  arithmetic; the figures are the amounts observed. */
    payoutMismatches: string[];
    /** The events the read of the logs lacks for the orders in scope: each
     *  such order's process is resolved, so it counts as paid by the Core's
     *  arithmetic, and the caller can read the logs again. */
    unread: Unread[];
    /** The meaning of exactly the labels emitted, in the legend's order. */
    legend: { key: FinancialStatementLabel; description: string }[];
}

interface TokenSums {
    buyerBonds: bigint;
    sellerBonds: bigint;
    paymentsReceived: bigint;
    paymentsPaid: bigint;
}

/**
 * The statements of `orders` in `scope`. In the seller and wallet scopes an
 * order counts only on the side the subject holds, compared without regard
 * to case; the process scope counts every order given.
 */
export function projectFinancialStatements(orders: readonly StatementOrder[], scope: StatementScope): FinancialStatements {
    const subject = scope.kind === "seller" ? scope.seller.toLowerCase() : scope.kind === "wallet" ? scope.wallet.toLowerCase() : null;
    const sums = new Map<string, TokenSums>();
    const cashFlow: CashFlowEntry[] = [];
    const payoutMismatches: string[] = [];
    const unread: Unread[] = [];
    let feesPaid = 0n;
    for (const o of orders) {
        // A fee is its payer's, whichever side of the order the payer holds:
        // either party may send the commit.
        if (o.orderFee && o.orderFee.amount > 0n && (scope.kind === "process" || o.orderFee.payer.toLowerCase() === subject)) {
            if (scope.kind !== "process") feesPaid += o.orderFee.amount;
            cashFlow.push({ kind: "commit-order-fee", orderHash: o.orderHash, party: o.orderFee.payer, amount: o.orderFee.amount });
        }
        const asBuyer = scope.kind === "process" || (scope.kind === "wallet" && o.buyer.toLowerCase() === subject);
        const asSeller = scope.kind === "process" || o.seller.toLowerCase() === subject;
        if (!asBuyer && !asSeller) continue;
        const token = (o.token ?? zeroAddress).toLowerCase();
        let s = sums.get(token);
        if (!s) {
            s = { buyerBonds: 0n, sellerBonds: 0n, paymentsReceived: 0n, paymentsPaid: 0n };
            sums.set(token, s);
        }
        const missing = missingResolution(o);
        if (missing) unread.push(missing);
        const buyer = asBuyer ? sidePosition(o, "buyer") : null;
        const seller = asSeller ? sidePosition(o, "seller") : null;
        if (buyer?.mismatched || seller?.mismatched) payoutMismatches.push(o.orderHash);
        if (buyer) {
            s.buyerBonds += buyer.stillLocked;
            s.paymentsPaid += buyer.paid;
            cashFlow.push({ kind: "commit-buyer-deposit", orderHash: o.orderHash, party: o.buyer, amount: buyer.locked });
        }
        if (seller) {
            s.sellerBonds += seller.stillLocked;
            s.paymentsReceived += seller.received;
            cashFlow.push({ kind: "commit-seller-deposit", orderHash: o.orderHash, party: o.seller, amount: seller.locked });
        }
        if (buyer && buyer.payout !== null) {
            cashFlow.push({ kind: "resolve-buyer-refund", orderHash: o.orderHash, party: o.buyer, amount: buyer.payout });
        }
        if (seller && seller.payout !== null) {
            cashFlow.push({ kind: "resolve-seller-payout", orderHash: o.orderHash, party: o.seller, amount: seller.payout });
        }
    }

    const byToken: TokenStatements[] = [];
    for (const [token, s] of sums) {
        if (scope.kind === "process") {
            byToken.push({
                token,
                balanceSheet: [
                    { key: "Balance held (Σ2P + Σ2G)", value: s.buyerBonds + s.sellerBonds },
                    { key: "Buyer's claim (Σ2P)", value: s.buyerBonds },
                    { key: "Sellers' claims (Σ2G)", value: s.sellerBonds },
                    // Resolution moves a payment from the buyer's claim to its
                    // seller and pays it in one transaction, so no block holds one payable.
                    { key: "Payment payable to sellers", value: 0n },
                ],
                incomeStatement: [],
            });
        } else if (scope.kind === "seller") {
            byToken.push({
                token,
                balanceSheet: [{ key: "Own bonds held by the Core (Σ2G)", value: s.sellerBonds }],
                incomeStatement: [{ key: "Payments received (ΣP resolved)", value: s.paymentsReceived }],
            });
        } else {
            byToken.push({
                token,
                balanceSheet: [
                    { key: "Own bonds held by the Core (Σ2G)", value: s.sellerBonds },
                    { key: "Own bonds as buyer held by the Core (Σ2P)", value: s.buyerBonds },
                ],
                incomeStatement: [
                    { key: "Payments received (ΣP resolved)", value: s.paymentsReceived },
                    { key: "Payments paid (ΣP resolved)", value: s.paymentsPaid },
                ],
            });
        }
    }

    const native: StatementRow[] = feesPaid > 0n ? [{ key: "Order fees paid (Σ, wei of ETH)", value: feesPaid }] : [];
    const emitted = new Set<string>([
        ...native.map((r) => r.key),
        ...byToken.flatMap((t) => [...t.balanceSheet, ...t.incomeStatement].map((r) => r.key)),
        ...cashFlow.map((c) => c.kind),
    ]);
    const legend = (Object.keys(FINANCIAL_STATEMENT_LEGEND) as FinancialStatementLabel[])
        .filter((key) => emitted.has(key))
        .map((key) => ({ key, description: FINANCIAL_STATEMENT_LEGEND[key] }));
    return { boundary: "protocol-enforced", scope, byToken, native, cashFlow, payoutMismatches, unread, legend };
}

/** One process's statements: one per seller, in the order the sellers first
 *  appear, then the process's own. */
export function projectAllFinancialStatements(orders: readonly StatementOrder[], processId: string): FinancialStatements[] {
    const sellers: string[] = [];
    for (const o of orders) if (!sellers.includes(o.seller)) sellers.push(o.seller);
    return [
        ...sellers.map((seller) => projectFinancialStatements(orders, { kind: "seller", seller })),
        projectFinancialStatements(orders, { kind: "process", processId }),
    ];
}
