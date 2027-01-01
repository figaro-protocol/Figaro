/**
 * @figaro-protocol/sdk/derive — Base-graph projections
 *
 * The two protocol-enforced graphs of docs/DATA_LAYER.md, projected
 * as first-class objects from already-fetched core events. Pure folds — the
 * caller supplies `CoreEvents` (a frontend cache or a node-side fetcher);
 * nothing here does I/O. Both COMPOSE the existing reconstruction path
 * (`reconstruct`/`Topology`) and bonding math (`calculateBonds`/
 * `calculateResolution`) rather than re-deriving either.
 *
 * - Process graph: who committed to what, under what terms, and whether the
 *   commitment resolved — `reconstruct()`'s topology, carried whole.
 * - Resolution graph: the per-order record of FigaroCore resolution — bonds
 *   locked at commit, payouts at resolve. LINEAR per process (FigaroCore's
 *   own view: a chain of commits against a monotonic cumulative-value
 *   accumulator); it carries no DAG topology — how orders relate is the
 *   process graph's business, and the two layers stay independent.
 */

import type { Hex, Address, Order, Process, BondBreakdown, ResolutionBreakdown } from "../types.js";
import { compareChainOrder, OrderState } from "../types.js";
import type { CoreEvents } from "../state.js";
import { Topology } from "../state.js";
import { calculateBonds, calculateResolution } from "../bonds.js";

// ── Process graph ───────────────────────────────────────────────────────────

/** The process graph with its truth boundary named: `reconstruct()`'s
 *  process topology, every node economically backed. */
export interface ProcessGraph {
    boundary: "protocol-enforced";
    processes: Map<Hex, Process>;
    /** The reconstruction's own `Topology`, carried whole — queries delegate
     *  its address filters (`getProcessesByBuyer`/`getOrdersBySeller`)
     *  instead of re-deriving them. `processes` is this object's map. */
    topology: Topology;
}

/**
 * Project the process graph from core events — the existing reconstruction,
 * labeled. The graph object is what the canonical queries fold over.
 */
export function projectProcessGraph(events: CoreEvents): ProcessGraph {
    const topology = new Topology();
    topology.applyEvents(events);
    return { boundary: "protocol-enforced", processes: topology.processes, topology };
}

/**
 * A process's orders in commit order: by the running total each commit
 * carried. FigaroCore refuses a zero payment (`ZeroPayment`), so the running
 * total rises with every commit and orders a process's commits on either
 * path, whatever the order the map or the block holds them in.
 */
export function commitOrder(process: Process): Order[] {
    return [...process.orders.values()].sort((a, b) =>
        a.runningTotal === b.runningTotal
            ? compareChainOrder(a, b)
            : a.runningTotal < b.runningTotal ? -1 : 1,
    );
}

// ── Resolution graph ────────────────────────────────────────────────────────

/** One order's resolution record: what FigaroCore locked at commit and what
 *  it pays at resolve. */
export interface ResolutionEntry {
    orderHash: Hex;
    buyer: Address;
    seller: Address;
    /** The order's value-added — the net transfer at resolution. */
    payment: bigint;
    /** The accumulator at this link — what the seller's bond scales to. */
    runningTotal: bigint;
    /** Bonds locked at commit (2× invariants), via `calculateBonds`. */
    locked: BondBreakdown;
    /** The payouts FigaroCore determines at resolution, via `calculateResolution` —
     *  what resolves, derived from the invariants (identical for active and
     *  resolved orders; the observed payouts below are the chain facts). */
    atResolution: ResolutionBreakdown;
    state: OrderState;
    /** Observed `OrderResolved` payout; null while the order is active —
     *  absence, never a fabricated expectation. */
    sellerPayout: bigint | null;
    buyerPayout: bigint | null;
    /** Block of the commit. */
    blockNumber: number;
}

/** One process's resolution chain — linear, in accumulator order. */
export interface ResolutionChain {
    processId: Hex;
    /** The process's one denomination (`token` is a signed field of every
     *  commitment; a process is monotoken by FigaroCore construction). */
    token: Address;
    runningTotal: bigint;
    resolved: boolean;
    /** As `Process.resolutionUnread`. */
    resolutionUnread?: boolean;
    /** Orders in running-total order — FigaroCore's own linear chain. */
    orders: ResolutionEntry[];
}

/** The resolution graph with its truth boundary named: every bond and payout
 *  on-chain, verified by contract invariants. */
export interface ResolutionGraph {
    boundary: "protocol-enforced";
    chains: Map<Hex, ResolutionChain>;
}

/**
 * Project the resolution graph from core events: a fold over
 * OrderCommitted/OrderResolved/ProcessResolved through the one
 * reconstruction path (`Topology`), emitting per-order resolution entries
 * grouped into per-process linear chains.
 */
export function projectResolutionGraph(events: CoreEvents): ResolutionGraph {
    const topology = new Topology();
    topology.applyEvents(events);

    const chains = new Map<Hex, ResolutionChain>();
    for (const process of topology.processes.values()) {
        const orders = commitOrder(process)
            .map((o): ResolutionEntry => {
                const locked = calculateBonds(o.runningTotal, o.payment);
                return {
                    orderHash: o.orderHash,
                    buyer: o.buyer,
                    seller: o.seller,
                    payment: o.payment,
                    runningTotal: o.runningTotal,
                    locked,
                    atResolution: calculateResolution(o.payment, locked.sellerBond, locked.buyerBond),
                    state: o.state,
                    sellerPayout: o.sellerPayout ?? null,
                    buyerPayout: o.buyerPayout ?? null,
                    blockNumber: o.blockNumber,
                };
            });
        chains.set(process.processId, {
            processId: process.processId,
            token: process.token,
            runningTotal: process.runningTotal,
            resolved: process.resolved,
            ...(process.resolutionUnread ? { resolutionUnread: true } : {}),
            orders,
        });
    }
    return { boundary: "protocol-enforced", chains };
}
