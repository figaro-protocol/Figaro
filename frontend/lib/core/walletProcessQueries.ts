"use client";

/**
 * Role-aware process queries. The `/orders` page calls this for BOTH roles
 * (buyer and seller) and merges the rows into one actor-neutral list — every
 * order the wallet is on. One row per commitment the wallet holds in a given
 * role, plus that order's metadata (counterparty, payment, token, status).
 *
 * Role asymmetry, straight from FigaroCore's star shape:
 *  - BUYER: the buyer is the buyer on EVERY order in its process
 *    (buyer == rootBuyer, FigaroCore commit invariant), so buyer rows
 *    dedupe to the ROOT commit — one row per process.
 *  - SELLER: a seller holds only its OWN order(s); nodes are co-equal,
 *    so a seller of a sub-order in someone else's process still sees its
 *    order — one row per committed order, no root filter.
 *
 * Diverges from `useWalletProcessIds` by carrying order metadata so the
 * row can render counterparty + payment without a second indexer call.
 */

import { useCallback, useEffect, useState } from "react";
import { useAccount, useChainId } from "wagmi";
import { calculateBonds, isOrderOpen, isProcessRoot, orderStateOf, type Address, type Order, type OrderState } from "@figaro-protocol/sdk";
import { projectProcessGraph, walletRecord } from "@figaro-protocol/sdk/derive";
import { getCoreEvents } from "@/lib/core/indexer";
import type { Order as StoreOrder } from "@/lib/core/store";
import { useWatchOrderEvents } from "@/lib/core/useWatchOrderEvents";
import { CONTRACTS } from "@/lib/core/contracts";
import { FAILED, PENDING, readNetwork, applyUntilCleanup, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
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

/**
 * Reads the connected wallet's commitments filtered by role. For
 * `role: "buyer"` returns one row per process where the wallet is the
 * rootBuyer (the root commit). For `role: "seller"` returns one row per
 * committed order the wallet sells — root or sub-order alike. The rows are a
 * `NetworkRead`: `failed` when the order read failed, never `[]`.
 */
export function useWalletProcessRows(role: PartyRole, subject?: `0x${string}`): {
    read: NetworkRead<WalletCommitmentRow[]>;
} {
    // The rows of an address. The connected wallet's by default; any address
    // when a reader names one — every order is public, and reading needs no wallet.
    const { address: connected } = useAccount();
    const address = subject ?? connected;
    const chainId = useChainId();
    const [read, setRead] = useState<NetworkRead<WalletCommitmentRow[]>>(PENDING);
    const [tick, setTick] = useState(0);

    // No subject yet reads as pending, set during render on the render the
    // inputs change (`useDepsChanged`); the effect reads only.
    const inputsChanged = useDepsChanged([address, chainId, role, tick]);
    if (inputsChanged && (!address || !chainId)) setRead(PENDING);

    useEffect(() => {
        if (!address || !chainId) return;
        return applyUntilCleanup(readNetwork("useWalletProcessRows", async () => {
            // The SDK fold — the same one `/data/explore` answers wallet
            // history with — fed from the cached logs; only the row
            // mapping below is this hook's own.
            const { events } = await getCoreEvents(chainId);
            const graph = projectProcessGraph(events);
            const record = walletRecord(graph, address as Address);

            const toRow = (order: Order, counterpartyOf: (o: Order) => string): WalletCommitmentRow => ({
                processId: order.processId,
                rootOrderHash: order.orderHash,
                counterparty: counterpartyOf(order),
                payment: order.payment,
                token: order.token,
                blockNumber: order.blockNumber,
                isResolved: !isOrderOpen(order),
            });

            // BUYER rows dedupe to the root commit — the buyer is buyer
            // on every order in its process (star shape), so the
            // fold's per-root-buyer processes give one row each. The root
            // within the process is the chain's (`isProcessRoot`).
            // SELLER rows are per-order: a seller holds only its own
            // order(s), and a sub-order seller in someone else's process
            // must still see what it is fulfilling — no root filter.
            const built: WalletCommitmentRow[] = role === "buyer"
                ? record.processesAsRootBuyer.flatMap((process) => {
                    const root = [...process.orders.values()].find(isProcessRoot);
                    return root ? [toRow(root, (o) => o.seller)] : [];
                })
                : record.ordersAsSeller.map((o) => toRow(o, (order) => order.buyer));
            built.sort((a, b) => b.blockNumber - a.blockNumber);
            return built;
        }), setRead);
    }, [address, chainId, role, tick]);

    // Re-read on new commits and resolutions, from every order emitter. The
    // watcher scans the same cache on each new head, so a commit performed on
    // this page (accept on /orders) is read with the block that carries it.
    // While the watcher cannot read, the rows read `failed`.
    const bump = useCallback(() => setTick((t) => t + 1), []);
    const watch = useWatchOrderEvents(bump, !!address && !!CONTRACTS.core);

    return { read: watch.status === "failed" ? FAILED : read };
}
