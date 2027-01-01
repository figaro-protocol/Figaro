/**
 * @figaro-protocol/sdk/derive — One side of one order
 *
 * What one side of an order locked, got back, paid or received, and what the
 * Core still holds for it: the one fold the wallet's ledger (`ledger.ts`) and
 * the financial statements (`statements.ts`) both sum, so the two never state
 * different figures for the same events.
 *
 * The bond is the Core's own (`calculateBonds`). The Core resolves every order
 * of a process together (`resolveProcess`), so an order of a process known
 * resolved is resolved and paid, and its bond is no longer held. What came
 * back is the payout its `OrderResolved` event carries where the reader has
 * it, and the Core's arithmetic (`calculateResolution`) where it has not. Up
 * to the bond it is the refund, and the rest is the payment the seller
 * received; what the buyer's bond lacks is the payment it paid. An
 * `OrderResolved` missing for an order of a resolved process is an incomplete
 * read of the logs, never a state of the order, and so is a missing
 * `ProcessResolved` where an order's event proves the process resolved:
 * `nameUnreadResolution` names each so the caller can read again, and no
 * figure changes for it.
 */

import { calculateBonds, calculateResolution } from "../bonds.js";
import { OrderState, isOrderOpen } from "../types.js";
import type { Unread } from "./scope.js";

/** The side of an order a wallet holds. */
export type LedgerSide = "buyer" | "seller";

/** The fields of an order its two positions are read from. */
export interface PositionOrder {
    orderHash: string;
    payment: bigint;
    runningTotal: bigint;
    state: OrderState;
    /** True where the process is known resolved (`Order.processResolved`),
     *  whether or not the order's own event was read. */
    processResolved?: boolean;
    /** The order's process, which names it where `processResolutionUnread`. */
    processId?: string;
    /** True where the process's own `ProcessResolved` was not read
     *  (`Order.processResolutionUnread`). */
    processResolutionUnread?: boolean;
    /** The payouts the order's `OrderResolved` event carries, where the
     *  reader kept them. */
    sellerPayout?: bigint | null;
    buyerPayout?: bigint | null;
}

/** One side's position in one order. */
export interface SidePosition {
    /** The bond this side locked at commit. */
    locked: bigint;
    /** True while neither the order nor its process is known resolved. */
    open: boolean;
    /** What the Core's arithmetic gives this side at resolution. */
    corePayout: bigint;
    /** The payout the order's event carries; null where the reader has none. */
    observedPayout: bigint | null;
    /** Whether the observed payout is another amount than the Core's arithmetic gives. */
    mismatched: boolean;
    /** What came back at resolution: the observed payout, or the Core's where
     *  none was observed. Null while the order is open. */
    payout: bigint | null;
    /** The part of the payout up to the bond. */
    refunded: bigint;
    /** What the buyer's bond did not get back. Zero for a seller. */
    paid: bigint;
    /** What a seller got beyond its bond. Zero for a buyer. */
    received: bigint;
    /** The bond the Core still holds. */
    stillLocked: bigint;
}

/** The position of `side` in `order`. */
export function sidePosition(order: PositionOrder, side: LedgerSide): SidePosition {
    const bonds = calculateBonds(order.runningTotal, order.payment);
    const core = calculateResolution(order.payment, bonds.sellerBond, bonds.buyerBond);
    const buys = side === "buyer";
    const locked = buys ? bonds.buyerBond : bonds.sellerBond;
    const corePayout = buys ? core.buyerPayout : core.sellerPayout;
    const open = isOrderOpen(order);
    const observedPayout = (open ? null : buys ? order.buyerPayout : order.sellerPayout) ?? null;
    const payout = open ? null : observedPayout ?? corePayout;
    const refunded = payout === null ? 0n : payout < locked ? payout : locked;
    return {
        locked, open, corePayout, observedPayout, payout, refunded,
        mismatched: observedPayout !== null && observedPayout !== corePayout,
        paid: buys && payout !== null ? locked - refunded : 0n,
        received: !buys && payout !== null ? payout - refunded : 0n,
        stillLocked: open ? locked : 0n,
    };
}

/** Adds to `unread` each event the read of the logs lacks for an order of a
 *  resolved process: its own `OrderResolved`, and its process's
 *  `ProcessResolved`, named once for all the orders of the process. It says
 *  the read was incomplete, and never that the order is unpaid. */
export function nameUnreadResolution(unread: Unread[], order: PositionOrder): void {
    if (order.state === OrderState.Active && !isOrderOpen(order)) {
        unread.push({
            part: "the payout of an order of a resolved process",
            orderHash: order.orderHash,
            reason: "its OrderResolved event is not in the logs read",
        });
    }
    if (!order.processResolutionUnread) return;
    const part = order.processId ? `the resolution of process ${order.processId}` : "the resolution of a process";
    if (!unread.some((u) => u.part === part)) {
        unread.push({ part, reason: "its ProcessResolved event is not in the logs read" });
    }
}
