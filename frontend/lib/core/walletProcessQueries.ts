/**
 * What a wallet's orders (`useOrdersOfWallet`, the one wallet-wide read) say
 * by role, and by process. `/orders` shows both roles' rows merged into one
 * actor-neutral list (`useWalletProcessRows`); the workspace opens the
 * wallet's processes (`useWalletProcessIds`).
 *
 * Role asymmetry, straight from FigaroCore's star shape:
 *  - BUYER: the buyer is the buyer on EVERY order in its process
 *    (buyer == rootBuyer, FigaroCore commit invariant), so buyer rows
 *    dedupe to the ROOT commit — one row per process.
 *  - SELLER: a seller holds only its OWN order(s); nodes are co-equal,
 *    so a seller of a sub-order in someone else's process still sees its
 *    order — one row per committed order, no root filter.
 */

import { calculateBonds, isOrderOpen, isProcessRoot, orderStateOf, type OrderState } from "@figaro-protocol/sdk";
import type { Order as StoreOrder } from "@/lib/core/store";
import { hexEqual } from "@/lib/shared/evm";

/** The two roles in a Figaro order commitment. */
export type PartyRole = "buyer" | "seller";

/** Whether `address` is the buyer or the seller of an order; the seller is
 *  null while none is named. */
export function isPartyOf(address: string | undefined, parties: { buyer: string; seller: string | null }): boolean {
    return hexEqual(address, parties.buyer) || hexEqual(address, parties.seller);
}

/** The role of `address` on a commitment it is a party to: the buyer when it
 *  is the buyer, else the seller. A wallet on both sides reads as the buyer. */
export function partyRoleOf(address: string | undefined, parties: { buyer: string; seller: string }): PartyRole {
    return hexEqual(address, parties.buyer) ? "buyer" : "seller";
}

/** The bond `role` locks on a commitment: the buyer twice the payment, the
 *  seller twice the running total (`calculateBonds`). */
export function bondOfRole(role: PartyRole, commitment: { runningTotal: bigint; payment: bigint }): bigint {
    const bonds = calculateBonds(commitment.runningTotal, commitment.payment);
    return role === "buyer" ? bonds.buyerBond : bonds.sellerBond;
}

/** The bond `address` itself locks on a commitment, or null for a wallet that
 *  is neither party (or no wallet): the Core pulls a bond from the buyer and
 *  the seller only, so such a wallet has none. Never the other party's bond
 *  and never zero. A wallet on both sides reads as the buyer. */
export function ownBond(
    address: string | undefined,
    commitment: { buyer: string; seller: string; runningTotal: bigint; payment: bigint },
): bigint | null {
    if (!hexEqual(address, commitment.buyer) && !hexEqual(address, commitment.seller)) return null;
    return bondOfRole(partyRoleOf(address, commitment), commitment);
}

/** The other party to `role` on a commitment: the party an incoming order came
 *  from, or the party an outbound order goes to. */
export function counterpartyOf<A extends string>(role: PartyRole, parties: { buyer: A; seller: A }): A {
    return role === "seller" ? parties.buyer : parties.seller;
}

/** One order's id + state inside a wallet-scoped process summary. */
interface OrderStub {
    id: string;
    state: OrderState;
}

/** A wallet-scoped process rollup derived from OrderCommitted/OrderResolved
 *  events — produced by `useWalletProcessIds`, consumed by the semantic model. */
export interface ProcessSummary {
    processId: string;
    orderCount: number;
    hasActive: boolean;
    createdAt: number;
    orders: OrderStub[];
}

/** One summary per process of `orders`, the newest first, each with its orders
 *  by hash. */
export function summarizeProcesses(orders: StoreOrder[]): ProcessSummary[] {
    const map = new Map<string, StoreOrder[]>();
    for (const o of orders) {
        const arr = map.get(o.processId) ?? [];
        arr.push(o);
        map.set(o.processId, arr);
    }
    const summaries: ProcessSummary[] = [];
    map.forEach((ords, processId) => {
        const sorted = ords.slice().sort((a, b) => (a.orderHash < b.orderHash ? -1 : a.orderHash > b.orderHash ? 1 : 0));
        summaries.push({
            processId,
            orderCount: ords.length,
            hasActive: ords.some(isOrderOpen),
            createdAt: Math.min(...ords.map((o) => o.blockNumber ?? Number.MAX_SAFE_INTEGER)),
            orders: sorted.map((o) => ({ id: o.orderHash, state: orderStateOf(o) })),
        });
    });
    return summaries.sort((a, b) => b.createdAt - a.createdAt);
}

export interface WalletCommitmentRow {
    processId: string;
    rootOrderHash: string;
    counterparty: string;
    payment: bigint;
    token: string;
    blockNumber: number;
    isResolved: boolean;
}

/** The rows of one side of `address`'s orders, the newest first. A buyer's are
 *  its processes, each by its root commit: the buyer is buyer on every order of
 *  its process, and the root is the chain's (`isProcessRoot`). A seller's are
 *  its orders: it holds only its own, and a sub-order in another's process is
 *  still one it fulfills. */
export function walletRowsOf(orders: readonly StoreOrder[], role: PartyRole, address: string | undefined): WalletCommitmentRow[] {
    return orders
        .filter((o) => (role === "buyer" ? hexEqual(o.buyer, address) && isProcessRoot(o) : hexEqual(o.seller, address)))
        .map((o) => ({
            processId: o.processId,
            rootOrderHash: o.orderHash,
            counterparty: counterpartyOf(role, o),
            payment: o.payment,
            token: o.token ?? "",
            blockNumber: o.blockNumber ?? 0,
            isResolved: !isOrderOpen(o),
        }))
        .sort((a, b) => b.blockNumber - a.blockNumber);
}
