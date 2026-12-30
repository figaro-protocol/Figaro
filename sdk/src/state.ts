/**
 * @figaro-protocol/sdk — State Reconstructor
 *
 * Builds a typed in-memory process topology from parsed events.
 * Stateless by default — call reconstruct() with events, get state out.
 * For incremental updates, use the Topology class.
 */

import type {
    Hex,
    Address,
    Order,
    Process,
    OrderCommittedEvent,
    OrderResolvedEvent,
    ProcessResolvedEvent,
    AgentProcessContext,
    AgentOrderContext,
} from "./types.js";
import { compareChainOrder, OrderState as OS } from "./types.js";
import type { ResolutionUniverse } from "./events.js";

// ── One-shot reconstruction ─────────────────────────────────────────────────

export interface CoreEvents {
    orderCommitted: OrderCommittedEvent[];
    orderResolved: OrderResolvedEvent[];
    processResolved: ProcessResolvedEvent[];
}

/**
 * Reconstruct the full process topology from parsed events.
 * Returns a Map<processId, Process>.
 */
export function reconstruct(events: CoreEvents): Map<Hex, Process> {
    const topology = new Topology();
    topology.applyEvents(events);
    return topology.processes;
}

// ── The root of a process, from the chain ───────────────────────────────────

/**
 * Whether a committed order is its process's root, read from the
 * `OrderCommitted` event alone: the root's `runningTotal` equals its own
 * `payment`. Both paths emit the two fields (`FigaroCore._emitCommitted`,
 * `FigaroBatchVerifier._emitCommitted`), and both refuse a root whose declared
 * running total is not its payment (`InvalidRootRunningTotal`, in
 * `FigaroCore.commit` and in the proof program). A later order adds a
 * non-zero payment to the running total, so its cumulative value is larger
 * than its payment. The agreement's topology leaf is never read here: it is
 * off the chain, and it may be absent or unread.
 */
export function isProcessRoot(order: { payment: bigint; runningTotal: bigint }): boolean {
    return order.runningTotal === order.payment;
}

// ── Incremental process topology ───────────────────────────────────────────────

/**
 * Mutable process topology that can be incrementally updated as new events arrive.
 * This is the "shadow state" an agent maintains.
 */
export class Topology {
    readonly processes = new Map<Hex, Process>();
    private readonly orderIndex = new Map<Hex, Order>();

    /** Apply a batch of events (e.g. from fetchCoreEvents). `path` names the
     *  path of the one contract that emitted every event of the batch, and
     *  marks each order and process those commits create (`Order.path`,
     *  `Process.path`); omitted, the events carry no path, as when both
     *  emitters' events arrive folded together. `batchVerifier` names that
     *  contract when it is a batch verifier, and marks each process the
     *  commits create (`Process.batchVerifier`). */
    applyEvents(events: CoreEvents, path?: ResolutionUniverse, batchVerifier?: Address): void {
        // 1. Process commits (sorted in chain order for deterministic replay)
        const sorted = [...events.orderCommitted].sort(compareChainOrder);
        for (const e of sorted) {
            this.applyOrderCommitted(e, path, batchVerifier);
        }

        // 2. Apply resolutions
        for (const e of events.orderResolved) {
            this.applyOrderResolved(e);
        }

        for (const e of events.processResolved) {
            this.applyProcessResolved(e);
        }
    }

    /** Get a single process by ID. */
    getProcess(processId: Hex): Process | undefined {
        return this.processes.get(processId);
    }

    /** Get a single order by hash. */
    getOrder(orderHash: Hex): Order | undefined {
        return this.orderIndex.get(orderHash);
    }

    /** All active (unresolved) processes. */
    getActiveProcesses(): Process[] {
        return [...this.processes.values()].filter((p) => !p.resolved);
    }

    /** All processes where the given address is the root buyer. */
    getProcessesByBuyer(buyer: Address): Process[] {
        const lc = buyer.toLowerCase();
        return [...this.processes.values()].filter(
            (p) => p.rootBuyer.toLowerCase() === lc,
        );
    }

    /** All orders where the given address is the seller. */
    getOrdersBySeller(seller: Address): Order[] {
        const lc = seller.toLowerCase();
        return [...this.orderIndex.values()].filter(
            (o) => o.seller.toLowerCase() === lc,
        );
    }

    /**
     * Build a structured context object for an agent.
     * This is the JSON briefing an LLM or specialized agent receives.
     */
    buildAgentContext(processId: Hex): AgentProcessContext | null {
        const process = this.processes.get(processId);
        if (!process) return null;

        const orders: AgentOrderContext[] = [...process.orders.values()].map((o) => ({
            orderHash: o.orderHash,
            buyer: o.buyer,
            seller: o.seller,
            payment: o.payment,
            runningTotal: o.runningTotal,
            state: o.state === OS.Active ? "Active" : "Resolved",
        }));

        return {
            processId,
            rootBuyer: process.rootBuyer,
            token: process.token,
            runningTotal: process.runningTotal,
            activeOrderCount: [...process.orders.values()].filter(
                (o) => o.state === OS.Active,
            ).length,
            resolved: process.resolved,
            orders,
            ...(process.path ? { path: process.path } : {}),
        };
    }

    // ── Internal event handlers ─────────────────────────────────────────────

    private applyOrderCommitted(e: OrderCommittedEvent, path: ResolutionUniverse | undefined, batchVerifier?: Address): void {
        const order: Order = {
            orderHash: e.orderHash,
            processId: e.processId,
            buyer: e.buyer,
            seller: e.seller,
            token: e.token,
            payment: e.payment,
            runningTotal: e.runningTotal,
            checkoutHash: e.checkoutHash,
            salt: e.salt,
            commitDeadline: e.commitDeadline,
            state: OS.Active,
            blockNumber: e.blockNumber,
            ...(e.logIndex === undefined ? {} : { logIndex: e.logIndex }),
            ...(this.processes.get(e.processId)?.resolved ? { processResolved: true } : {}),
            ...(path ? { path } : {}),
        };

        this.orderIndex.set(e.orderHash, order);

        let process = this.processes.get(e.processId);
        if (!process) {
            process = {
                processId: e.processId,
                rootBuyer: e.buyer,
                token: e.token,
                runningTotal: e.runningTotal,
                orders: new Map(),
                resolved: false,
                ...(path ? { path } : {}),
                ...(batchVerifier ? { batchVerifier } : {}),
            };
            this.processes.set(e.processId, process);
        } else {
            // Update cumulative value (monotonic — always grows)
            if (e.runningTotal > process.runningTotal) {
                process.runningTotal = e.runningTotal;
            }
        }

        process.orders.set(e.orderHash, order);
    }

    private applyOrderResolved(e: OrderResolvedEvent): void {
        const order = this.orderIndex.get(e.orderHash);
        if (!order) return;

        order.state = OS.Resolved;
        order.sellerPayout = e.sellerPayout;
        order.buyerPayout = e.buyerPayout;
    }

    private applyProcessResolved(e: ProcessResolvedEvent): void {
        const process = this.processes.get(e.processId);
        if (!process) return;

        process.resolved = true;
        for (const order of process.orders.values()) order.processResolved = true;
    }
}
