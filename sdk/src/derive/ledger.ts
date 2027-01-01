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
 * returned are the payouts at resolution, split by the bond the order locked:
 * what comes back up to the bond is the refund, and the rest is the payment
 * received. An order whose observed payout differs
 * from what the Core's arithmetic gives (`calculateResolution`) is listed in
 * `payoutMismatches`, never corrected. Every order of a resolved process is
 * resolved and paid: where its `OrderResolved` event was not read, the
 * payouts are the Core's arithmetic, and the missing event is listed in
 * `unread`, since the read of the logs was incomplete. Each side of each order
 * is read by `sidePosition` (`position.ts`), which the financial statements sum too.
 *
 * Amounts in different tokens are never summed: each token has its own row.
 */

import type { Address, Hex } from "../types.js";
import type { ResolutionGraph } from "./graphs.js";
import { nameUnreadResolution, sidePosition, type LedgerSide } from "./position.js";
import type { ReadScope, Unread } from "./scope.js";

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
    /** The events the read of the logs lacks; no figure changes for them. */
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
            const order = { ...entry, processId: chain.processId, processResolved: chain.resolved, processResolutionUnread: chain.resolutionUnread };
            nameUnreadResolution(unread, order);
            for (const side of sides) {
                const held = sidePosition(order, side);
                orders.push({
                    processId: chain.processId,
                    orderHash: entry.orderHash,
                    token: chain.token,
                    side,
                    locked: held.locked,
                    open: held.open,
                    observedPayout: held.observedPayout,
                    corePayout: held.corePayout,
                });
                const totals = row[side];
                for (const sum of Object.keys(totals) as (keyof LedgerTotals)[]) totals[sum] += held[sum];
                if (held.mismatched && !payoutMismatches.includes(entry.orderHash)) {
                    payoutMismatches.push(entry.orderHash);
                }
            }
        }
    }
    return { boundary: "protocol-enforced", scope, wallet, byToken, orders, payoutMismatches, unread };
}
