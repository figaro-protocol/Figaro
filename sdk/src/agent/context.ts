/**
 * @figaro-protocol/sdk/agent — Context Provider
 *
 * Stateful wrapper around Topology + PublicClient.
 * Handles sync, incremental updates, and structured briefings.
 *
 * Usage:
 *   const ctx = new FigaroContext(client, addresses);
 *   await ctx.sync();
 *   const briefing = ctx.getProcessBriefing(processId);
 */

import type { PublicClient } from "viem";
import type {
    Hex,
    Address,
    FigaroAddresses,
    Process,
    Order,
} from "../types.js";
import type {
    RegisteredClause,
    RegisteredMember,
    RegisteredProcessDesign,
    AgreementBinding,
} from "../registries/types.js";
import { OrderState } from "../types.js";
import { Topology } from "../state.js";
import { walletRecord } from "../derive/queries.js";
import { batchVerifiersOf, fetchCoreEvents, type ResolutionUniverse } from "../events.js";
import { DiscoveryGraph, fetchDiscoveryEvents } from "../discovery.js";

// ── Agent context (the JSON briefing an agent receives) ─────────────────────

export interface AgentProcessContext {
    processId: Hex;
    rootBuyer: Address;
    token: Address;
    runningTotal: bigint;
    activeOrderCount: number;
    resolved: boolean;
    orders: AgentOrderContext[];
    /** The path the process runs on (`Process.path`), where the reader knew it. */
    path?: ResolutionUniverse;
}

export interface AgentOrderContext {
    orderHash: Hex;
    buyer: Address;
    seller: Address;
    payment: bigint;
    runningTotal: bigint;
    state: "Active" | "Resolved";
}

/**
 * Build a structured context object for an agent.
 * This is the JSON briefing an LLM or specialized agent receives.
 */
export function buildAgentContext(topology: Topology, processId: Hex): AgentProcessContext | null {
    const process = topology.getProcess(processId);
    if (!process) return null;

    const orders: AgentOrderContext[] = [...process.orders.values()].map((o) => ({
        orderHash: o.orderHash,
        buyer: o.buyer,
        seller: o.seller,
        payment: o.payment,
        runningTotal: o.runningTotal,
        state: o.state === OrderState.Active ? "Active" : "Resolved",
    }));

    return {
        processId,
        rootBuyer: process.rootBuyer,
        token: process.token,
        runningTotal: process.runningTotal,
        activeOrderCount: [...process.orders.values()].filter(
            (o) => o.state === OrderState.Active,
        ).length,
        resolved: process.resolved,
        orders,
        ...(process.path ? { path: process.path } : {}),
    };
}

export interface SyncResult {
    /** Number of new OrderCommitted events ingested. */
    newCommits: number;
    /** Number of new OrderResolved events ingested. */
    newResolutions: number;
    /** Number of new registrations ingested from the list of keys under the clause kind. */
    newClauses: number;
    /** Number of new MemberRegistered/MemberProfileUpdated events ingested. */
    newMembers: number;
    /** Number of new registrations ingested from the list of keys under the process design kind. */
    newProcessDesigns: number;
    /** Number of new registrations ingested from the list of keys under the agreement kind. */
    newAgreements: number;
    /** Block number synced up to. */
    syncedToBlock: bigint;
}

/**
 * Stateful context that an agent maintains.
 * Wraps Topology with chain sync capabilities.
 */
export class FigaroContext {
    /** The processes this agent is in — reconstructed from the order events
     *  of both paths, each order and process marked with the path that
     *  emitted it. */
    readonly topology: Topology;
    /** What EXISTS on the network — the live clause/seller/process-design catalog.
     *  A parallel family (registries have no on-chain edges to FigaroCore), so
     *  a distinct reducer, never folded into `topology`. */
    readonly discovery: DiscoveryGraph;
    readonly client: PublicClient;
    readonly addresses: FigaroAddresses;

    /** Last synced block number. */
    private lastSyncedBlock: bigint = 0n;

    /** Polling interval ID (if watching). */
    private pollIntervalId: ReturnType<typeof setInterval> | null = null;

    constructor(client: PublicClient, addresses: FigaroAddresses) {
        this.client = client;
        this.addresses = addresses;
        this.topology = new Topology();
        this.discovery = new DiscoveryGraph();
    }

    /**
     * Sync all events from chain — both the agent's processes AND the network
     * catalog (the registries). First call fetches from genesis; subsequent
     * calls fetch only new blocks (incremental). Registry families whose address
     * is unconfigured simply contribute nothing.
     */
    async sync(): Promise<SyncResult> {
        const fromBlock = this.lastSyncedBlock > 0n ? this.lastSyncedBlock + 1n : 0n;
        // cacheTime:0 — viem caches getBlockNumber for ~pollingInterval, so an
        // agent that syncs right after its own write would see a stale head and
        // skip its just-emitted event. sync() must always read the true head.
        const currentBlock = await this.client.getBlockNumber({ cacheTime: 0 });

        if (currentBlock < fromBlock) {
            return {
                newCommits: 0,
                newResolutions: 0,
                newClauses: 0,
                newMembers: 0,
                newProcessDesigns: 0,
                newAgreements: 0,
                syncedToBlock: this.lastSyncedBlock,
            };
        }

        // Each order emitter is read apart, so every order and process carries
        // the path whose contract emitted it (`Order.path`, `Process.path`):
        // `fetchCoreEvents` reads the emitters it is given, and given one
        // address it reads that one. The two paths share no state, so the
        // two streams fold into one topology without meeting.
        // The batch path's emitters are the live verifier and each one the
        // deployment replaced, which still holds the processes committed
        // through it: each process carries the verifier that holds it
        // (`Process.batchVerifier`).
        const verifiers = batchVerifiersOf(this.addresses);
        const [direct, batches, discoveryEvents] = await Promise.all([
            fetchCoreEvents(this.client, { core: this.addresses.core }, fromBlock, currentBlock),
            Promise.all(verifiers.map((verifier) => fetchCoreEvents(this.client, { core: verifier }, fromBlock, currentBlock))),
            fetchDiscoveryEvents(this.client, this.addresses, fromBlock, currentBlock),
        ]);

        this.topology.applyEvents(direct, "direct");
        batches.forEach((events, i) => this.topology.applyEvents(events, "batch", verifiers[i]));
        const batch = batches.length === 0 ? null : {
            orderCommitted: batches.flatMap((events) => events.orderCommitted),
            orderResolved: batches.flatMap((events) => events.orderResolved),
        };
        this.discovery.applyEvents(discoveryEvents);
        this.lastSyncedBlock = currentBlock;

        return {
            newCommits: direct.orderCommitted.length + (batch?.orderCommitted.length ?? 0),
            newResolutions: direct.orderResolved.length + (batch?.orderResolved.length ?? 0),
            newClauses: discoveryEvents.clauseRegistered.length,
            newMembers: discoveryEvents.memberRegistered.length,
            newProcessDesigns: discoveryEvents.processDesignRegistered.length,
            newAgreements: discoveryEvents.agreementRegistered.length,
            syncedToBlock: currentBlock,
        };
    }

    /**
     * Get a structured JSON briefing for a process.
     * This is what you feed to an LLM or specialized agent.
     */
    getProcessBriefing(processId: Hex): AgentProcessContext | null {
        return buildAgentContext(this.topology, processId);
    }

    /** Get the raw Process object. */
    getProcess(processId: Hex): Process | undefined {
        return this.topology.getProcess(processId);
    }

    /** Get a single order by hash. */
    getOrder(orderHash: Hex): Order | undefined {
        return this.topology.getOrder(orderHash);
    }

    /** All processes where `address` is the root buyer. */
    getProcessesAsBuyer(address: Address): Process[] {
        return this.topology.getProcessesByBuyer(address);
    }

    /** All orders where `address` is the seller. */
    getOrdersAsSeller(address: Address): Order[] {
        return this.topology.getOrdersBySeller(address);
    }

    /** All active (unresolved) processes. */
    getActiveProcesses(): Process[] {
        return this.topology.getActiveProcesses();
    }

    /** All processes where `address` is a party to an order, as its buyer or
     *  its seller: the processes of the wallet's record (`walletRecord`, the
     *  one definition of a wallet's orders). */
    getMyProcesses(address: Address): Process[] {
        const record = walletRecord({ boundary: "protocol-enforced", processes: this.topology.processes, topology: this.topology }, address);
        const mine = new Set([...record.ordersAsBuyer, ...record.ordersAsSeller].map((o) => o.processId));
        return [...this.topology.processes.values()].filter((p) => mine.has(p.processId));
    }

    // ── Discovery (the cold-start catalog) ─────────────────────────────────

    /** All live-staked clauses on the network. */
    getClauses(): RegisteredClause[] {
        return this.discovery.getClauses();
    }

    /** Every live-staked member on the network — buyers and sellers alike (the
     *  member stake is one deposit for both postures). */
    getMembers(): RegisteredMember[] {
        return this.discovery.getMembers();
    }

    /** All live-staked process designs on the network — the process designs an agent can
     *  instantiate from a cold start. */
    getProcessDesigns(): RegisteredProcessDesign[] {
        return this.discovery.getProcessDesigns();
    }

    /** All live-staked registered agreements — what a designer composes a new
     *  process design from. */
    getAgreements(): AgreementBinding[] {
        return this.discovery.getAgreements();
    }

    /** A registered agreement's binding by key WHATEVER its stake — what
     *  hydrating a process design's agreement reads (`hydrateProcessDesign`). */
    getAgreementBinding(agreementHash: Hex): AgreementBinding | undefined {
        return this.discovery.getAgreementBinding(agreementHash);
    }

    /**
     * Start polling for new events at the given interval.
     * Calls the callback after each sync with new events.
     */
    startWatching(
        intervalMs: number,
        onSync?: (result: SyncResult) => void,
    ): void {
        if (this.pollIntervalId !== null) return; // Already watching

        this.pollIntervalId = setInterval(async () => {
            const result = await this.sync();
            if (result.newCommits > 0 || result.newResolutions > 0) {
                onSync?.(result);
            }
        }, intervalMs);
    }

    /** Stop polling. */
    stopWatching(): void {
        if (this.pollIntervalId !== null) {
            clearInterval(this.pollIntervalId);
            this.pollIntervalId = null;
        }
    }

    /** Current synced block. */
    get syncedBlock(): bigint {
        return this.lastSyncedBlock;
    }
}
