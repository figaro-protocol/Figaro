/**
 * Cached event log indexer — the single query layer for all historical
 * on-chain event reads.
 *
 * Every hook that needs historical logs calls functions from this module,
 * never `getLogs` directly. Under the hood, cachedGetLogs (from eventCache.ts)
 * caches all events per (chainId, endpoint, contract, eventName) in IndexedDB,
 * and later calls fetch only the blocks past the cursor. No reader here takes
 * a client: every scan reads through the page's own client on one of the
 * page's endpoints, never a wallet's provider. Each reader's call chooses that
 * endpoint once (`historyRead`) and every scan of the call reads through it,
 * so a call that joins several scans joins one endpoint's rows.
 *
 * The cache is the visitor's own, in its browser, over the endpoint it
 * reads through. The project hosts no indexer: each reader brings its own
 * access to the events (`docs/DESIGN_DECISIONS.md` § 50). The hooks never
 * touch getLogs directly, so a reader that prefers another source changes
 * this one file. The order consumers read the parsed history through
 * `getCoreEvents` and live updates through `useWatchOrderEvents`
 * (`@/lib/core/useWatchOrderEvents`), both over every order emitter. This
 * file imports nothing from `wagmi`, so a page with no wallet provider reads
 * through it; the live watcher is a wagmi hook and lives apart. The watcher
 * reads through this file too: on each new head it scans the same cache, so
 * it delivers only rows the history holds.
 */

import {
    cachedGetLogs,
    cachedGetReceiptLogs,
    deploymentBlock,
    historyRead,
    scanServiceHost,
    scannedThrough,
    type HistoryRead,
    type HistoryReadOptions,
    type HistoryView,
} from "./eventCache";
import { hexEqual } from "@/lib/shared/evm";
import { CONTRACTS } from "./contracts";
import {
    EV_ORDER_COMMITTED,
    EV_ORDER_SELLER,
    EV_ORDER_RESOLVED,
    EV_PROCESS_RESOLVED,
    parseOrderCommittedLogs,
    parseOrderResolvedLogs,
    parseProcessResolvedLogs,
    type Address,
    type CoreEvents,
    type Order,
    type ResolutionUniverse,
} from "@figaro-protocol/sdk";
import { getRetiredBatchVerifiers } from "@/lib/core/batchVerifiers";
import { projectProcessGraph, walletRecord, type ReadScope } from "@figaro-protocol/sdk/derive";

/** Every contract that emits the Core's order and process events: the Core,
 *  the batch verifier, and each verifier the deployment replaced, which still
 *  holds the processes committed through it. */
export const ORDER_EMITTERS = (): string[] => [CONTRACTS.core, CONTRACTS.batchVerifier, ...getRetiredBatchVerifiers()];

/** The order emitters of each path. Every emitter sends one set of topics,
 *  so the address of a log is what says which path a row is on. */
const EMITTER_PATHS = (): ReadonlyArray<readonly [ResolutionUniverse, readonly string[]]> => [
    ["direct", [CONTRACTS.core]],
    ["batch", [CONTRACTS.batchVerifier, ...getRetiredBatchVerifiers()]],
];

/** Whether one of `emitters` sent a log at `address`. */
const sentBy = (emitters: readonly string[], address: string | undefined): boolean =>
    emitters.some((emitter) => !!emitter && hexEqual(address, emitter));

/** The path whose contract emitted a log at `address`, or null when no
 *  order emitter of this deployment did. */
function emitterPath(address: string | undefined): ResolutionUniverse | null {
    return EMITTER_PATHS().find(([, emitters]) => sentBy(emitters, address))?.[0] ?? null;
}

/** Each path's share of a mixed set of order-emitter logs, parsed: the logs a
 *  path's own contract emitted, read by their address at read time. A path
 *  whose contract is not configured, or emitted none of the logs, is absent. */
export function parseCoreLogsByPath(logs: {
    committed: readonly unknown[];
    resolved: readonly unknown[];
    processResolved: readonly unknown[];
}): Array<{ path: ResolutionUniverse; events: CoreEvents }> {
    const out: Array<{ path: ResolutionUniverse; events: CoreEvents }> = [];
    for (const [path, emitters] of EMITTER_PATHS()) {
        const mine = (rows: readonly unknown[]) =>
            rows.filter((log) => sentBy(emitters, (log as { address?: string }).address));
        const own = { committed: mine(logs.committed), resolved: mine(logs.resolved), processResolved: mine(logs.processResolved) };
        if (own.committed.length + own.resolved.length + own.processResolved.length === 0) continue;
        out.push({ path, events: parseCoreLogs(own) });
    }
    return out;
}

export type IndexedLog = Awaited<ReturnType<typeof cachedGetLogs>>[number];
type IndexedLogWithArgs = IndexedLog & { args?: Record<string, unknown> };

// ── Dual-source merge helper ─────────────────────────────────────────────────

/**
 * Fetch the same event type from one or more contract addresses and merge
 * results by block number (ascending). The order and process events have two
 * emitters: FigaroCore on the direct path and FigaroBatchVerifier on the batch
 * path, which emits the same events for every batched order.
 */
export async function cachedGetLogsMulti(
    chainId: number,
    addresses: string[],
    opts: { event: Parameters<typeof cachedGetLogs>[1]["event"]; eventName: string },
    read: HistoryReadOptions = {},
): Promise<IndexedLog[]> {
    const validAddrs = addresses.filter((a) => !!a);
    if (validAddrs.length === 0) return [];
    const one = await historyRead(read);
    const results = await Promise.all(
        validAddrs.map((addr) =>
            cachedGetLogs(chainId, {
                address: addr as `0x${string}`,
                event: opts.event,
                eventName: opts.eventName,
            }, one),
        ),
    );
    if (results.length === 1) return results[0];
    // Merge and sort by block, then by position in the block.
    const merged = results.flat();
    merged.sort(
        (a, b) =>
            Number(a.blockNumber ?? 0) - Number(b.blockNumber ?? 0) ||
            Number(a.logIndex ?? 0) - Number(b.logIndex ?? 0),
    );
    return merged;
}

function getLogArgs(log: IndexedLog): Record<string, unknown> {
    return (log as IndexedLogWithArgs).args ?? {};
}

export function getStringArg(log: IndexedLog, key: string): string | null {
    const value = getLogArgs(log)[key];
    return typeof value === "string" ? value : null;
}

// ---------------------------------------------------------------------------
// Low-level: cached full-event-type fetchers
// ---------------------------------------------------------------------------

/** `read`: the call's view and whether it serves a party's own act
 *  (`HistoryReadOptions`). */
export async function getAllOrderCommitted(chainId: number, read: HistoryReadOptions = {}) {
    return cachedGetLogsMulti(chainId, ORDER_EMITTERS(), {
        event: EV_ORDER_COMMITTED,
        eventName: "OrderCommitted",
    }, read);
}

export async function getAllOrderResolved(chainId: number, read: HistoryReadOptions = {}) {
    return cachedGetLogsMulti(chainId, ORDER_EMITTERS(), {
        event: EV_ORDER_RESOLVED,
        eventName: "OrderResolved",
    }, read);
}

/** `ProcessResolved` — the process-level resolution event. The per-order
 *  readers above answer "what happened to this order"; this one is the third
 *  leg of the SDK's `CoreEvents` triple (`getCoreEvents`), which the graph
 *  projections (`@figaro-protocol/sdk/derive`) fold to know a process closed. */
async function getAllProcessResolved(chainId: number, read: HistoryReadOptions = {}) {
    return cachedGetLogsMulti(chainId, ORDER_EMITTERS(), {
        event: EV_PROCESS_RESOLVED,
        eventName: "ProcessResolved",
    }, read);
}

// ---------------------------------------------------------------------------
// Parsed: the SDK's `CoreEvents` triple (live: `useWatchOrderEvents`)
// ---------------------------------------------------------------------------

/** The raw-log shape the SDK parsers take — cached rows and watcher logs both
 *  carry data/topics, so the one decoder runs over either. */
type SdkLogs = Parameters<typeof parseOrderCommittedLogs>[0];

/** Decode raw order-emitter logs into the SDK's `CoreEvents` triple; each
 *  parser keeps only its own event, so a mixed batch decodes in one pass. */
function parseCoreLogs(logs: {
    committed: readonly unknown[];
    resolved: readonly unknown[];
    processResolved: readonly unknown[];
}): CoreEvents {
    return {
        orderCommitted: parseOrderCommittedLogs(logs.committed as unknown as SdkLogs),
        orderResolved: parseOrderResolvedLogs(logs.resolved as unknown as SdkLogs),
        processResolved: parseProcessResolvedLogs(logs.processResolved as unknown as SdkLogs),
    };
}

/** The Core's order and process history across every order emitter, as the
 *  raw cached rows of its three events: what `getCoreEvents` parses, and what
 *  the live watcher (`useWatchOrderEvents`) tells new rows from delivered ones
 *  by. */
export async function getCoreLogs(chainId: number, read: HistoryReadOptions = {}): Promise<{
    committed: IndexedLog[];
    resolved: IndexedLog[];
    processResolved: IndexedLog[];
}> {
    const one = await historyRead(read);
    const [committed, resolved, processResolved] = await Promise.all([
        getAllOrderCommitted(chainId, one),
        getAllOrderResolved(chainId, one),
        getAllProcessResolved(chainId, one),
    ]);
    return { committed, resolved, processResolved };
}

/** The Core's order and process history across every order emitter, parsed
 *  — the one read every order consumer starts from. `committedLogs` are the
 *  raw `OrderCommitted` rows, kept for a reader that follows a commit to its
 *  transaction's receipt (`getReceiptLogsOf`). `byPath` is the same history
 *  split by the path whose contract emitted each row, for a reader that marks
 *  each order with its path (`Topology.applyEvents(events, path)`).
 *  `read`: the call's view and whether it serves a party's own act
 *  (`HistoryReadOptions`). */
export async function getCoreEvents(
    chainId: number,
    read: HistoryReadOptions = {},
): Promise<{
    events: CoreEvents;
    committedLogs: IndexedLog[];
    byPath: Array<{ path: ResolutionUniverse; events: CoreEvents }>;
}> {
    const { committed, resolved, processResolved } = await getCoreLogs(chainId, read);
    return {
        events: parseCoreLogs({ committed, resolved, processResolved }),
        committedLogs: committed,
        byPath: parseCoreLogsByPath({ committed, resolved, processResolved }),
    };
}

/** The order and process events `getCoreEvents` reads, by the names the cache
 *  keeps them under. */
const CORE_EVENT_NAMES = ["OrderCommitted", "OrderResolved", "ProcessResolved"] as const;

/** Where `getCoreEvents` read through `view`: the chain, the host of the
 *  view's endpoint, the deployment's first block, and the lowest block
 *  through which this browser's cache holds every order emitter's three
 *  events (`scannedThrough`), so every log in that range was read. Null when
 *  the view's endpoint is one the cache keeps nothing for, or an event was
 *  not read through it: the range is then not known, and a page shows no
 *  figure that would need it. */
export function coreReadScope(chainId: number, view: HistoryView): ReadScope | null {
    const endpoint = scanServiceHost(view.client);
    if (endpoint === null) return null;
    const contracts = ORDER_EMITTERS().filter((a) => !!a) as Address[];
    let toBlock: bigint | null = null;
    for (const contract of contracts) {
        for (const eventName of CORE_EVENT_NAMES) {
            const through = scannedThrough(chainId, view, contract, eventName);
            if (through === null) return null;
            if (toBlock === null || through < toBlock) toBlock = through;
        }
    }
    if (toBlock === null) return null;
    return { chainId, endpoint, fromBlock: deploymentBlock(), toBlock, contracts };
}

/** The path the chain holds `processId` on: the path whose contract emitted
 *  an `OrderCommitted` under it. Null when no emitter holds it (a new
 *  process, or one the page cannot read: a failed read throws). */
export async function processPath(
    chainId: number,
    processId: string,
    read: HistoryReadOptions = {},
): Promise<ResolutionUniverse | null> {
    const committed = await getAllOrderCommitted(chainId, read);
    const log = committed.find((l) => hexEqual(getStringArg(l, "processId") ?? "", processId));
    return log ? emitterPath((log as { address?: string }).address) : null;
}

/** The `OrderCommitted` row among `committed` that names `orderHash`, with
 *  the path its emitter is on (null when neither order emitter of this
 *  deployment sent it); null when no row names the order. The one lookup of
 *  an order's commit by its hash. */
export function committedOrderLog(
    committed: readonly IndexedLog[],
    orderHash: string,
): { log: IndexedLog; path: ResolutionUniverse | null } | null {
    const log = committed.find((l) => hexEqual(getStringArg(l, "orderHash"), orderHash));
    return log ? { log, path: emitterPath((log as { address?: string }).address) } : null;
}

/** Every order `wallet` is a party to (buyer or seller), once each — an order
 *  where the wallet is both parties appears once — ordered by block. The fold
 *  is the SDK's (`projectProcessGraph` + `walletRecord`), the same one
 *  `/data/explore` answers wallet history with. */
export function walletOrders(events: CoreEvents, wallet: string): Order[] {
    const record = walletRecord(projectProcessGraph(events), wallet as Address);
    const seen = new Set<string>();
    const orders: Order[] = [];
    for (const o of [...record.ordersAsBuyer, ...record.ordersAsSeller]) {
        if (seen.has(o.orderHash)) continue;
        seen.add(o.orderHash);
        orders.push(o);
    }
    return orders.sort((a, b) => a.blockNumber - b.blockNumber);
}

// ---------------------------------------------------------------------------
// Higher-level: filtered queries (client-side filter on cached data)
// ---------------------------------------------------------------------------

/** OrderCommitted logs where the indexed buyer matches. */
export async function getOrderCommittedByBuyer(chainId: number, buyer: string, read: HistoryReadOptions = {}) {
    const all = await getAllOrderCommitted(chainId, read);
    return all.filter((log) => hexEqual(getStringArg(log, "buyer"), buyer));
}

/** Every OrderSeller log from both order emitters (`FigaroCore` and
 *  `FigaroBatchVerifier`), through the event cache. It passes no topic, so the
 *  indexed seller is not used in the read: the caller filters by seller on the
 *  client. */
async function getAllOrderSeller(chainId: number, read: HistoryReadOptions = {}) {
    return cachedGetLogsMulti(chainId, ORDER_EMITTERS(), {
        event: EV_ORDER_SELLER,
        eventName: "OrderSeller",
    }, read);
}

/**
 * OrderCommitted logs where the seller matches.
 * Uses the OrderSeller companion event, its seller matched on the client, to find orderHashes,
 * then pulls the full OrderCommitted log for each matching order.
 */
export async function getOrderCommittedBySeller(chainId: number, seller: string, read: HistoryReadOptions = {}) {
    const one = await historyRead(read);
    const sellerLogs = await getAllOrderSeller(chainId, one);
    const matchHashes = new Set(
        sellerLogs
            .filter((log) => hexEqual(getStringArg(log, "seller"), seller))
            .map((log) => getStringArg(log, "orderHash"))
            .filter((orderHash): orderHash is string => typeof orderHash === "string"),
    );
    if (matchHashes.size === 0) return [];
    const all = await getAllOrderCommitted(chainId, one);
    return all.filter((log) => {
        const orderHash = getStringArg(log, "orderHash");
        return orderHash ? matchHashes.has(orderHash) : false;
    });
}

/** The logs of the transaction that emitted `log` — read once per
 *  transaction hash and cached beside the event logs. A commit transaction's
 *  receipt carries any funding legs (`readFundingLegs`,
 *  `@figaro-protocol/sdk/derive`). `read.view`: the view `log` was scanned
 *  through, which the receipt is read through. */
export async function getReceiptLogsOf(chainId: number, log: IndexedLog, read: Pick<HistoryRead, "view">) {
    const transactionHash = log.transactionHash as `0x${string}` | null | undefined;
    if (!transactionHash) return null;
    return cachedGetReceiptLogs(chainId, {
        transactionHash,
        blockHash: (log.blockHash as `0x${string}` | null | undefined) ?? null,
    }, read);
}

// The attestation readers (AttestationCoordinator, and the verifier's
// re-emissions) are lib/core/attestationIndexer.ts.
