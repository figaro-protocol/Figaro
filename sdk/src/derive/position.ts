/**
 * @figaro-protocol/sdk/derive — One side of one order
 *
 * What one side of an order locked, got back, paid or received, and what the
 * Core still holds for it: the one fold the wallet's ledger (`ledger.ts`) and
 * the financial statements (`statements.ts`) both sum, so the two never state
 * different figures for the same events.
 *
 * The bond is the Core's own (`calculateBonds`). What comes back at
 * resolution is the payout the `OrderResolved` event carries where the reader
 * has it: up to the bond it is the refund, and the rest is the payment the
 * seller received; what the buyer's bond lacks is the payment it paid. A
 * reader whose projection of a resolved order carries no payout gets the
 * Core's arithmetic (`calculateResolution`). An order of a resolved process
 * whose own `OrderResolved` was not read holds no bond and has no payout: it
 * is unread (`unreadPayout`), and nothing stands in for it.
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
    /** The payouts the order's `OrderResolved` event carries, where the
     *  reader kept them. */
    sellerPayout?: bigint | null;
    buyerPayout?: bigint | null;
}

/** One side's position in one order. */
export interface SidePosition {
    /** The bond this side locked at commit. */
    locked: bigint;
    /** True while the order is not resolved. */
    open: boolean;
    /** What the Core's arithmetic gives this side at resolution. */
    corePayout: bigint;
    /** The payout the order's event carries; null where the reader has none. */
    observedPayout: bigint | null;
    /** What came back at resolution; null where nothing did or it was not read. */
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
    const resolved = order.state === OrderState.Resolved;
    const observedPayout = (resolved ? (buys ? order.buyerPayout : order.sellerPayout) : null) ?? null;
    const payout = resolved ? observedPayout ?? corePayout : null;
    const refunded = payout === null ? 0n : payout < locked ? payout : locked;
    const open = isOrderOpen(order);
    return {
        locked, open, corePayout, observedPayout, payout, refunded,
        paid: buys && payout !== null ? locked - refunded : 0n,
        received: !buys && payout !== null ? payout - refunded : 0n,
        stillLocked: open ? locked : 0n,
    };
}

/** The unread part an order of a resolved process leaves when its own
 *  `OrderResolved` was not read, or null for any other order. */
export function unreadPayout(order: PositionOrder): Unread | null {
    if (order.state === OrderState.Resolved || isOrderOpen(order)) return null;
    return {
        part: "the payout of an order of a resolved process",
        orderHash: order.orderHash,
        reason: "its OrderResolved event is not in the logs read",
    };
}
