/**
 * @figaro-protocol/sdk/derive — One wallet's ledger across its processes
 *
 * `walletRecord` lists the orders a wallet holds a side of and sums nothing.
 * `walletLedger` sums them: per token and per side, what the wallet locked,
 * paid, received and had refunded, and what is still locked. A pure fold over
 * the resolution graph, so a stranger with the same events gets the same
 * numbers.
 *
 * The amounts locked are the Core's own: twice the payment for the buyer and
 * twice the running total for the seller (`calculateBonds`). The amounts
 * returned are the payouts each `OrderResolved` event carries, split by the
 * bond the order locked: what comes back up to the bond is the refund, and
 * the rest is the payment received. An order whose observed payout differs
 * from what the Core's arithmetic gives (`calculateResolution`) is listed in
 * `payoutMismatches`, never corrected. An order of a resolved process whose
 * `OrderResolved` event was not read is listed in `unread`, and no payout
 * stands in for it.
 *
 * Amounts in different tokens are never summed: each token has its own row.
 */

import type { Address, Hex } from "../types.js";
import { OrderState } from "../types.js";
import type { ResolutionGraph } from "./graphs.js";
import type { ReadScope, Unread } from "./scope.js";

/** The side of an order a wallet holds. */
export type LedgerSide = "buyer" | "seller";

/** One side of one order, as the wallet holds it. */
export interface LedgerOrder {
    processId: Hex;
    orderHash: Hex;
    token: Address;
    side: LedgerSide;
    /** The bond this side locked at commit. */
    locked: bigint;
    /** True while the order's process is not resolved. */
    open: boolean;
    /** The payout the `OrderResolved` event carries for this side; null while
     *  the order is open or where that event was not read. */
    observedPayout: bigint | null;
    /** The payout the Core's arithmetic gives for this side at resolution. */
    corePayout: bigint;
}

/** One side's totals in one token. */
export interface LedgerTotals {
    /** Every bond this side locked, open orders included. */
    locked: bigint;
    /** The payments this side paid at resolution (the buyer side). */
    paid: bigint;
    /** The payments this side received at resolution (the seller side). */
    received: bigint;
    /** The bonds returned at resolution. */
    refunded: bigint;
    /** The bonds still locked: those of orders not resolved. */
    stillLocked: bigint;
}

/** One token's totals, the two sides apart. */
export interface LedgerToken {
    token: Address;
    buyer: LedgerTotals;
    seller: LedgerTotals;
}

/** The ledger of one wallet over the events of `scope`. */
export interface WalletLedger {
    boundary: "protocol-enforced";
    scope: ReadScope;
    wallet: Address;
    /** Per token (key: the token address in lowercase). */
    byToken: Map<string, LedgerToken>;
    /** One row per side the wallet holds, in commit order within each process. */
    orders: LedgerOrder[];
    /** Order hashes whose observed payout differs from the Core's arithmetic. */
    payoutMismatches: Hex[];
    unread: Unread[];
}

function emptyTotals(): LedgerTotals {
    return { locked: 0n, paid: 0n, received: 0n, refunded: 0n, stillLocked: 0n };
}

/**
 * The ledger of `wallet` over a resolution graph projected from the events
 * read in `scope` (`projectResolutionGraph`). A wallet on both sides of one
 * order has a row for each side.
 */
export function walletLedger(graph: ResolutionGraph, wallet: Address, scope: ReadScope): WalletLedger {
    const lc = wallet.toLowerCase();
    const byToken = new Map<string, LedgerToken>();
    const orders: LedgerOrder[] = [];
    const payoutMismatches: Hex[] = [];
    const unread: Unread[] = [];

    for (const chain of graph.chains.values()) {
        const tokenKey = chain.token.toLowerCase();
        for (const entry of chain.orders) {
            const sides: LedgerSide[] = [];
            if (entry.buyer.toLowerCase() === lc) sides.push("buyer");
            if (entry.seller.toLowerCase() === lc) sides.push("seller");
            if (sides.length === 0) continue;

            let row = byToken.get(tokenKey);
            if (!row) {
                row = { token: chain.token, buyer: emptyTotals(), seller: emptyTotals() };
                byToken.set(tokenKey, row);
            }
            const resolved = entry.state === OrderState.Resolved;
            // A process resolves every order at once, so an order of a
            // resolved process is closed even where its own event is unread.
            const open = !resolved && !chain.resolved;
            if (!resolved && chain.resolved) {
                unread.push({
                    part: "the payout of an order of a resolved process",
                    orderHash: entry.orderHash,
                    reason: "its OrderResolved event is not in the logs read",
                });
            }
            for (const side of sides) {
                const locked = side === "buyer" ? entry.locked.buyerBond : entry.locked.sellerBond;
                const corePayout = side === "buyer" ? entry.atResolution.buyerPayout : entry.atResolution.sellerPayout;
                const observed = resolved ? (side === "buyer" ? entry.buyerPayout : entry.sellerPayout) : null;
                orders.push({
                    processId: chain.processId,
                    orderHash: entry.orderHash,
                    token: chain.token,
                    side,
                    locked,
                    open,
                    observedPayout: observed,
                    corePayout,
                });
                const totals = row[side];
                totals.locked += locked;
                if (observed === null) {
                    // Open, or closed with no payout read: the bond counts as
                    // still locked only while the order is open.
                    if (open) totals.stillLocked += locked;
                    continue;
                }
                if (observed !== corePayout && !payoutMismatches.includes(entry.orderHash)) {
                    payoutMismatches.push(entry.orderHash);
                }
                const refunded = observed < locked ? observed : locked;
                totals.refunded += refunded;
                if (side === "buyer") totals.paid += locked - refunded;
                else totals.received += observed - refunded;
            }
        }
    }
    return { boundary: "protocol-enforced", scope, wallet, byToken, orders, payoutMismatches, unread };
}
