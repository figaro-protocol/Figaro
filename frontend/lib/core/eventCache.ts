/**
 * The visitor's own cache of event logs, in this browser's IndexedDB, filled
 * by incremental scans over `eth_getLogs`.
 *
 * No contract stores a history: each reader rebuilds it from the events,
 * through an endpoint it chooses, and the project hosts and rents no indexer
 * (docs/DESIGN_DECISIONS.md § 50). This file is that reader's store in the
 * reference frontend. The first read of one contract's event, on one chain,
 * through one endpoint, scans every log from the deployment's first block (its
 * deployment record's `deploymentBlock`, else block 0) up to the chain's latest
 * block and keeps the logs with that block as the cursor; each later read scans
 * only from the cursor onward. A cursor above the chain's latest block is
 * dropped and the scan starts again from the first block, as after a devnet
 * restart.
 *
 * The cache's key names the chain, the endpoint the scan reads through
 * (`scanService`: a hash of the endpoint's address, so no address with a key
 * in it is stored in the clear), the contract and the event. A scan through
 * one endpoint never resumes from another endpoint's cursor: a node that
 * dropped old receipts or answered a range empty leaves its gap in its own
 * entry, and the same filter read through another endpoint scans again from
 * the first block. A client whose endpoint the code cannot name (a wallet's
 * own provider, which answers per request, or a transport with no address)
 * is read directly over the whole range, and nothing is kept for it.
 *
 * Every scan, and every cached receipt, reads through the page's standalone
 * client on the page's endpoints (`publicClient`, on `pageRpcUrls`: the
 * visitor's own endpoint, else the site's one or its list), never a wallet's
 * provider. Every entry point takes a view (`HistoryRead`): the one endpoint a
 * reader's call reads through, chosen once at the start of that call
 * (`historyRead`, `openHistoryView`). Where the site names a list, that is the
 * first endpoint that answers, and every scan, receipt and point read of the
 * call goes through it, so no call mixes two endpoints at two heads. A
 * receipt is refused when its block is not the one the caller's log names.
 * The entry points take no client, only a view the cache made, so no caller
 * hands in another; a reader whose endpoint is a link's own (the evidence
 * page) scans through `getLogsAdaptive` and keeps nothing here.
 *
 * A second reading. When the visitor's connected wallet serves the page's
 * chain and the visitor has entered no endpoint of its own, the wallet's own
 * service reads the same history again (`setSecondHistoryReader`), and the
 * SDK's pure check (`checkEndpointLogAgreement`) compares the two sets of
 * logs, by block, transaction, log index and content, up to the lowest block
 * both services call finalized (`compareWithSecondReader`); the rows after it
 * are never compared, and no point read is. Where the two disagree, a read of
 * that entry throws `HistoryDisagreementError`, so the reader's state is
 * `failed` (`lib/shared/networkRead.ts`) and nothing stands in for it: the
 * page never shows the wallet's rows, never the union of the two, and never
 * says which service is right. A read whose result decides what the wallet
 * may send, where the chain refuses the wrong act (`ownAct`), is compared all
 * the same, and what is found reaches the page, but it never waits on the
 * comparison and never fails for it: it returns the page's endpoint's rows. A
 * second service that cannot answer leaves the range unchecked, to be
 * compared on a later read. No wallet, no second reading, and nothing is said.
 *
 * The cache returns the logs `getLogs` returns. BigInt values survive the
 * IndexedDB round-trip through a tagged JSON encoding. Receipts are kept
 * beside the logs by transaction hash, checked against the block hash the
 * caller holds (`cachedGetReceiptLogs`).
 */

import { checkEndpointLogAgreement, fetchLogsChunked, logReadRetry, type EndpointLogAgreementReport } from "@figaro-protocol/sdk";
import { getAbiItem, keccak256, stringToHex, type Abi, type Hex, type PublicClient } from "viem";
import { hexEqual } from "@/lib/shared/evm";
import { pageRecord } from "@/lib/shared/chains";
import { publicClient } from "@/lib/shared/publicClient";

/** The page's standalone client on the page's endpoints, never a wallet's: the
 *  client of every head the watchers follow, and of every point read that
 *  joins no scan. Where the site names one endpoint, scans read through it
 *  too. Where it names a list, its point reads try the list in order, and each
 *  scan reads through one endpoint of it (`scanServiceClients`); a reader that
 *  joins a scan's rows with point reads makes them through the scan's own
 *  endpoint (`openHistoryView`). */
export const scanClient = (): PublicClient => publicClient as unknown as PublicClient;

/** The page's endpoints a scan may read through, in order, each its own
 *  client: the `scanServices` the page's client carries when the site names a
 *  list for the chain (`lib/shared/publicClient.ts`), else the page's client
 *  alone. */
export function scanServiceClients(): PublicClient[] {
    const page = scanClient() as PublicClient & { scanServices?: readonly PublicClient[] };
    return page.scanServices && page.scanServices.length > 0 ? [...page.scanServices] : [page];
}

/** The endpoint one scan reads through, from its start to its end: the first of
 *  the page's endpoints that answers the chain's latest block when the scan
 *  starts. The scan never moves to another endpoint part way: the cache is
 *  kept for each endpoint, and a history is never made of two endpoints'
 *  answers. A scan whose endpoint then fails fails, and the next read starts
 *  again from the first. With no endpoint answering, the last refusal
 *  propagates. */
async function scanStartClient(): Promise<PublicClient> {
    const clients = scanServiceClients();
    if (clients.length === 1) return clients[0];
    let refusal: unknown;
    for (const client of clients) {
        try {
            await client.getBlockNumber({ cacheTime: 0 });
            return client;
        } catch (err) {
            refusal = err;
        }
    }
    throw refusal;
}

/** Every new head of the chain, as the scan client polls it
 *  (`eth_blockNumber`, never a filter): `onHead` with each new block number,
 *  `onError` with each poll that reached no answer. A watcher of new events
 *  scans the cache from its cursor on each head, so a row it delivers is a row
 *  the history holds, read from the one endpoint the history is read from.
 *  Every caller passes the same options, so viem runs one poll for the page
 *  however many watchers subscribe. Returns the unsubscribe. */
export function watchScanHead(onHead: (head: bigint) => void, onError: (err: Error) => void): () => void {
    return scanClient().watchBlockNumber({ poll: true, onBlockNumber: onHead, onError });
}

type PublicGetLogsParams = NonNullable<Parameters<PublicClient["getLogs"]>[0]>;

type CachedLog = {
    blockNumber?: number | bigint | null;
    transactionHash?: Hex | null;
    logIndex?: number | bigint | null;
    args?: Record<string, unknown>;
} & Record<string, unknown>;

// ---------------------------------------------------------------------------
// In-memory first layer (avoids IDB reads on re-renders within the same
// page session)
// ---------------------------------------------------------------------------

interface CacheEntry {
    logs: CachedLog[];
    cursor: bigint; // last synced block number
}

const mem = new Map<string, CacheEntry>();

// Dedup in-flight fetches: if two hooks call cachedGetLogs for the same key
// concurrently, we coalesce into a single RPC round-trip.
const inflight = new Map<string, Promise<CachedLog[]>>();

// ---------------------------------------------------------------------------
// Key helpers
// ---------------------------------------------------------------------------

/** The endpoint a scan reads through, as the client's transport names it:
 *  the first 16 bytes of the keccak-256 hash of its http address, so a key
 *  carried in the address is never stored. Null for a transport that names no
 *  single endpoint: a wallet-first transport, whose wallet provider answers
 *  each request (`connectorFirstTransport`), a transport with no address, and
 *  a test double. */
export function scanService(client: unknown): Hex | null {
    const url = httpTransportUrl(client);
    return url === null ? null : (keccak256(stringToHex(url)).slice(0, 34) as Hex);
}

/** The address of a client's http transport, or null for any other transport. */
function httpTransportUrl(client: unknown): string | null {
    const transport = (client as { transport?: { key?: unknown; url?: unknown } } | null)?.transport;
    if (transport?.key !== "http" || typeof transport.url !== "string" || transport.url === "") return null;
    return transport.url;
}

function cacheKey(chainId: number, service: Hex, contract: string, eventName: string): string {
    return `${chainId}:${service}:${contract.toLowerCase()}:${eventName}`;
}

/** The block the page's deployment starts at, from its deployment record; a scan of this deployment starts here. */
export const deploymentBlock = (): bigint => {
    const block = pageRecord()?.deploymentBlock;
    return block === undefined ? 0n : BigInt(block);
};

// ---------------------------------------------------------------------------
// BigInt-safe JSON encoding
// ---------------------------------------------------------------------------

const BI_TAG = "\x00bi:";

function replacer(_k: string, v: unknown): unknown {
    return typeof v === "bigint" ? `${BI_TAG}${v.toString()}` : v;
}

function reviver(_k: string, v: unknown): unknown {
    return typeof v === "string" && v.startsWith(BI_TAG) ? BigInt(v.slice(BI_TAG.length)) : v;
}

// ---------------------------------------------------------------------------
// IndexedDB persistence (best-effort — failures are silent)
// ---------------------------------------------------------------------------

const DB_NAME = "figaro-events";
const DB_VERSION = 1;
const STORE = "logs";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
    if (typeof indexedDB === "undefined") return Promise.reject(new Error("no indexedDB"));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE)) {
                db.createObjectStore(STORE);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
            dbPromise = null;
            reject(req.error);
        };
    });
    return dbPromise;
}

async function idbRead(key: string): Promise<CacheEntry | null> {
    try {
        const db = await openDB();
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readonly");
            const req = tx.objectStore(STORE).get(key);
            req.onsuccess = () => {
                const val = req.result;
                if (!val) {
                    resolve(null);
                    return;
                }
                try {
                    resolve({
                        logs: JSON.parse(val.logs, reviver),
                        cursor: BigInt(val.cursor),
                    });
                } catch {
                    resolve(null);
                }
            };
            req.onerror = () => resolve(null);
        });
    } catch {
        return null;
    }
}

async function idbWrite(key: string, logs: CachedLog[], cursor: bigint): Promise<void> {
    try {
        const db = await openDB();
        await new Promise<void>((resolve) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).put(
                { logs: JSON.stringify(logs, replacer), cursor: cursor.toString() },
                key,
            );
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
    } catch {
        // silent — cache miss is fine
    }
}

// ---------------------------------------------------------------------------
// Adaptive range scan
// ---------------------------------------------------------------------------

/**
 * `client.getLogs` over `[fromBlock, latest]`, in ONE call when the provider
 * allows it and in sequential sub-ranges when it does not. Each sub-range is
 * read through the SDK's reader (`fetchLogsChunked`, one chunk the size of
 * the window): it asks the same sub-range again on an answer that is the
 * node's state rather than the request's (pruned history, a rate limit,
 * under `logReadRetry`), and it refuses a log from any contract but the one
 * asked about. The window adaptation is this reader's own, since the SDK's
 * reader keeps a fixed chunk: every other refusal halves the current window
 * and the scan continues from where it stopped. A provider's block-range cap
 * is read from what it answers, never from the words of its error, which no
 * two gateways share — so a 50-block cap is walked in reads within 50
 * blocks. An error that persists down to a one-block range is the node's
 * real answer and propagates unchanged, the last retried answer included. A
 * retried answer whose budget is spent, and the SDK's refusal of a log from
 * another address, propagate at once. `latest` is resolved once so the
 * sub-ranges chunk against one snapshot. Exported for the cache and its test
 * — the cache is the ONE place logs are read.
 */
/** The two calls the scan needs — structural, so a viem `PublicClient` and
 *  a test double both fit. */
export type LogScanClient = {
    getBlockNumber(args?: { cacheTime?: number }): Promise<bigint>;
    getLogs(params: {
        address: `0x${string}`;
        event: PublicGetLogsParams["event"];
        fromBlock: bigint;
        toBlock: bigint;
    }): Promise<readonly unknown[]>;
};

/** The SDK reader's refusal of a log from a contract other than the one asked
 *  about (`fetchLogsChunked`); the SDK names it in its own words, the one
 *  error of the reader that is not a node's. */
function isForeignLogRefusal(err: unknown): boolean {
    return err instanceof Error && err.message.startsWith("fetchLogsChunked: the node answered a log query for ");
}

/** How many times a range is asked while the node answers it empty: a public
 *  RPC sometimes answers eth_getLogs with an empty list and no error, so an
 *  empty answer is not taken for an empty range until it was given again.
 *  Two asks, not the monitor's three (`scripts/monitor-sepolia.mjs`): most
 *  ranges of a young deployment are empty, every visitor's browser pays each
 *  ask against a public node that limits its rate, and the monitor runs once
 *  a day. */
export const EMPTY_RANGE_ASKS = 2;

/** Every log of `params.address` from `params.fromBlock` to `params.toBlock`,
 *  or to the chain's latest block read now when `toBlock` is omitted; a caller
 *  that keeps how far the scan went passes the `toBlock` it read. */
export async function getLogsAdaptive(
    client: LogScanClient,
    params: { address: `0x${string}`; event: PublicGetLogsParams["event"]; fromBlock: bigint; toBlock?: bigint },
    options: { retryDelayMs?: (attempt: number) => number } = {},
): Promise<CachedLog[]> {
    // Uncached: viem memoizes getBlockNumber for `cacheTime` (4 s default);
    // a read fired right after a receipt would otherwise bound the range
    // BELOW the block that just landed and miss its events.
    const toBlock = params.toBlock ?? (await client.getBlockNumber({ cacheTime: 0 }));
    if (params.fromBlock > toBlock) return [];
    const logs: CachedLog[] = [];
    let from = params.fromBlock;
    let window = toBlock - from + 1n;
    while (from <= toBlock) {
        const to = from + window - 1n < toBlock ? from + window - 1n : toBlock;
        try {
            let chunk: Awaited<ReturnType<typeof fetchLogsChunked>> = [];
            for (let ask = 0; ask < EMPTY_RANGE_ASKS && chunk.length === 0; ask++) {
                chunk = await fetchLogsChunked(client as unknown as PublicClient, {
                    address: params.address,
                    fromBlock: from,
                    toBlock: to,
                    chunkSize: to - from + 1n,
                    ...(params.event ? { events: [params.event] } : {}),
                    ...(options.retryDelayMs ? { retryDelayMs: options.retryDelayMs } : {}),
                });
            }
            logs.push(...(chunk as unknown as CachedLog[]));
            from = to + 1n;
        } catch (err) {
            // The SDK's reader spent the retry budget of an answer that is
            // the node's state, or refused a log from another contract: its
            // answer, never a range cap.
            if (logReadRetry(err) || isForeignLogRefusal(err)) throw err;
            if (window <= 1n) throw err;
            window = window / 2n;
        }
    }
    return logs;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

declare const historyViewBrand: unique symbol;

/** One reader's view of the chain: one of the page's endpoints, which every
 *  scan and every point read of that reader's call goes through, so a reader
 *  never joins rows one endpoint returned with values another endpoint
 *  returned at another head. Made only by `openHistoryView`, so it is always
 *  one of the page's own clients, never a wallet's. */
export type HistoryView = { readonly client: PublicClient; readonly [historyViewBrand]: true };

/** A view on the endpoint a scan reads through when it starts now
 *  (`scanStartClient`): the first of the page's endpoints that answers. With
 *  no endpoint answering, the last refusal propagates. */
export async function openHistoryView(): Promise<HistoryView> {
    return { client: await scanStartClient() } as HistoryView;
}

/** How one reader's call reads the history.
 *
 *  `view`: the one endpoint the call reads through (`openHistoryView`). A
 *  reader that makes several scans, or joins a scan's rows with point reads
 *  (a contract call, a block, a transaction, a receipt), opens one view and
 *  passes it to every scan, and makes its point reads through `view.client`.
 *
 *  `ownAct`: the read's result decides what the connected wallet may send, or
 *  whether it may send, and the chain refuses the wrong act, so a wrong row
 *  costs the party only gas. Such a read is still compared with the second
 *  reading, and a disagreement still reaches the page
 *  (`subscribeHistoryDisagreements`), but the comparison never delays the
 *  read and a disagreement never fails it: the rows are the page's endpoint's.
 *  A gate the chain never checks again is no such read. */
export type HistoryReadOptions = { readonly ownAct?: boolean; readonly view?: HistoryView };

/** A reader's call with its view chosen: what every scan of the cache takes. */
export type HistoryRead = HistoryReadOptions & { readonly view: HistoryView };

/** `read` with its view: the one it carries, else a view opened now. A reader
 *  calls it once at the start of its call and passes the result to every scan
 *  and point read of that call. */
export async function historyRead(read: HistoryReadOptions = {}): Promise<HistoryRead> {
    return read.view ? (read as HistoryRead) : { ...read, view: await openHistoryView() };
}

/**
 * Every log of one contract's event, read through the endpoint of
 * `read.view`.
 *
 * Fetches ALL logs for the given (contract, event) — no arg-based filtering
 * at the RPC level. Callers filter client-side on the returned array. This
 * ensures a single cache per event type and endpoint that serves all query
 * shapes. A client whose endpoint `scanService` cannot name is scanned over
 * the whole range from the deployment block, and nothing is cached for it.
 */
export async function cachedGetLogs(
    chainId: number,
    params: {
        address: `0x${string}`;
        event: unknown;
        eventName: string;
    },
    read: HistoryRead,
): Promise<CachedLog[]> {
    const client = read.view.client;
    const service = scanService(client);
    if (service === null) {
        return getLogsAdaptive(client as unknown as LogScanClient, {
            address: params.address,
            event: params.event as PublicGetLogsParams["event"],
            fromBlock: deploymentBlock(),
        });
    }
    const key = cacheKey(chainId, service, params.address, params.eventName);

    // Coalesce concurrent requests for the same key
    let promise = inflight.get(key);
    if (!promise) {
        promise = _fetchAndCache(client, chainId, key, params);
        inflight.set(key, promise);
        const settled = () => inflight.delete(key);
        promise.then(settled, settled);
    }
    const rows = await promise;
    const reader = secondReader;
    if (reader === null) return rows;
    const compared = compareWithSecondReader(reader, chainId, client, key, params, rows, mem.get(key)?.cursor ?? null);
    if (read.ownAct) {
        // The comparison runs on, and what it finds reaches the page; the act's read never waits on it.
        compared.catch(() => { });
        return rows;
    }
    await compared;
    return rows;
}

/**
 * `publicClient.getContractEvents` shaped over the cache: resolves the event
 * from the ABI and returns EVERY log of that event for the contract, from
 * the deployment block, adaptively chunked and cached. Callers that used to
 * pass RPC-side `args` filters filter the returned array instead — one cache
 * per (contract, event) serves every query shape (see `cachedGetLogs`).
 */
export async function cachedGetContractEvents(
    chainId: number,
    params: { address: `0x${string}`; abi: Abi | readonly unknown[]; eventName: string },
    read: HistoryRead,
): Promise<CachedLog[]> {
    const event = abiEvent(params.abi, params.eventName, "cachedGetContractEvents");
    return cachedGetLogs(chainId, { address: params.address, event, eventName: params.eventName }, read);
}

/** The block through which this browser's cache holds one contract's event
 *  as read through the endpoint of `view`: the cursor of its entry, which the
 *  entry's scans cover from the deployment block. Null when the cache keeps
 *  nothing for that endpoint (`scanService`), or when the event was not read
 *  through it in this page's session. */
export function scannedThrough(chainId: number, view: HistoryView, contract: string, eventName: string): bigint | null {
    const service = scanService(view.client);
    if (service === null) return null;
    return mem.get(cacheKey(chainId, service, contract, eventName))?.cursor ?? null;
}

/** The host of the endpoint a client reads through, for a page to name it:
 *  never the whole address, which may carry a key in its path or query. Null
 *  for a transport that names no single http endpoint (`scanService`). */
export function scanServiceHost(client: unknown): string | null {
    const url = httpTransportUrl(client);
    if (url === null) return null;
    try {
        return new URL(url).host;
    } catch {
        return null;
    }
}

/** The ABI item named `eventName`; throws, naming `reader`, when the ABI has none. */
export function abiEvent(abi: Abi | readonly unknown[], eventName: string, reader: string) {
    const event = getAbiItem({ abi: abi as Abi, name: eventName });
    if (!event) throw new Error(`${reader}: ${eventName} is not in the given ABI`);
    return event;
}

async function _fetchAndCache(
    client: PublicClient,
    _chainId: number,
    key: string,
    params: { address: `0x${string}`; event: unknown; eventName: string },
): Promise<CachedLog[]> {
    // 1. Check memory
    let entry = mem.get(key) ?? null;

    // 2. Fall back to IDB
    if (!entry) {
        entry = await idbRead(key);
        if (entry) mem.set(key, entry);
    }

    // 3. Chain-reset detection: if the chain's latest block is behind the
    //    cached cursor, the node was likely restarted (e.g. Anvil). Discard
    //    the stale cache and re-scan from the deployment block, and forget
    //    how far the entry was compared with a second reading: those blocks
    //    belong to the chain before the reset.
    if (entry) {
        const latestBlock = await client.getBlockNumber({ cacheTime: 0 });
        if (latestBlock < entry.cursor) {
            entry = null;
            mem.delete(key);
            forgetComparisons(key);
        }
    }

    // 4. Determine start block
    const startBlock = entry ? entry.cursor + 1n : deploymentBlock();

    // 5. Fetch incremental logs — adaptively chunked: public providers cap
    //    an eth_getLogs block range (1 000 / 10 000 / 50 000 blocks depending
    //    on the gateway) and refuse the whole-range read a devnet answers in
    //    one call; the first visit to a public network otherwise never loads.
    //    The latest block is read once, here: the scan covers up to it and
    //    the cursor is that same block, so a block landing during the scan
    //    is read by the next one.
    const scannedTo = await client.getBlockNumber({ cacheTime: 0 });
    const fresh = await getLogsAdaptive(client as unknown as LogScanClient, {
        address: params.address,
        event: params.event as PublicGetLogsParams["event"],
        fromBlock: startBlock,
        toBlock: scannedTo,
    });

    // 6. Cursor: the block the scan covered, never below the cached cursor.
    const newCursor = entry && entry.cursor > scannedTo ? entry.cursor : scannedTo;

    // 7. Merge with dedup — use (blockNumber, txHash, logIndex) as fingerprint
    const existing = entry?.logs ?? [];
    let merged: CachedLog[];
    if (existing.length > 0 && fresh.length > 0) {
        const seen = new Set<string>(
            existing.map((l) => `${l.blockNumber}:${l.transactionHash}:${l.logIndex}`),
        );
        const uniqueFresh = fresh.filter(
            (l) => !seen.has(`${l.blockNumber}:${l.transactionHash}:${l.logIndex}`),
        );
        merged = [...existing, ...uniqueFresh];
    } else {
        merged = [...existing, ...fresh];
    }
    const updated: CacheEntry = { logs: merged, cursor: newCursor };
    mem.set(key, updated);

    // 8. Persist (non-blocking), unless a second reading disagreed with this
    //    entry in this session: its rows are then not kept for the next visit,
    //    which reads the endpoint again from the deployment block.
    if (!unpersisted.has(key)) idbWrite(key, merged, newCursor).catch(() => { });

    return merged;
}


// ---------------------------------------------------------------------------
// A second reading: the connected wallet's own service
// ---------------------------------------------------------------------------

/** The calls the comparison makes of a second reader: the scan's two, and the
 *  block the service calls finalized. */
export type SecondHistoryReaderClient = LogScanClient & {
    getBlock(args: { blockTag: "finalized" }): Promise<{ number: bigint | null }>;
    getChainId(): Promise<number>;
};

/** A second service the visitor already has for the page's chain. `id` names
 *  it among the services this browser has compared with (the wallet's
 *  connector), never by an address: a wallet's service has none the page can
 *  read. */
export type SecondHistoryReader = { readonly id: string; readonly client: SecondHistoryReaderClient };

/** One disagreement between the page's endpoint and the second reading over
 *  one contract's event: the SDK's report, its endpoints labeled `page` and
 *  `second`. */
// lint-allow-duplicate-symbol: the type of one disagreement; `historyDisagreements` reads the list and `useHistoryDisagreements` is its React subscription
export type HistoryDisagreement = {
    readonly contract: `0x${string}`;
    readonly eventName: string;
    readonly report: EndpointLogAgreementReport;
};

/** The error a read of a disagreeing entry throws: the reader's state is then
 *  `failed`, and nothing stands in for the rows. */
export class HistoryDisagreementError extends Error {
    readonly disagreement: HistoryDisagreement;
    constructor(disagreement: HistoryDisagreement) {
        super(
            `The page's endpoint and the connected wallet's service return different ${disagreement.eventName} ` +
            `events of ${disagreement.contract} in blocks ${disagreement.report.fromBlock} to ${disagreement.report.toBlock}.`,
        );
        this.name = "HistoryDisagreementError";
        this.disagreement = disagreement;
    }
}

let secondReader: SecondHistoryReader | null = null;
/** Each disagreement found with the present second reader, by entry and reader. */
const disagreements = new Map<string, HistoryDisagreement>();
const comparisons = new Map<string, Promise<void>>();
/** The last block of an entry compared with a second reader and found in agreement. */
const comparedTo = new Map<string, bigint>();
/** The entries a second reading disagreed with in this session: their rows are
 *  not written to IndexedDB again, and the stored copy is removed, so a row the
 *  cache kept from a block later reorganised away is not kept for good. */
const unpersisted = new Set<string>();
const disagreementListeners = new Set<() => void>();
let disagreementSnapshot: readonly HistoryDisagreement[] = [];

function disagreementsChanged(): void {
    disagreementSnapshot = [...disagreements.values()];
    for (const listener of disagreementListeners) listener();
}

/** The key under which one entry's comparison with one second reader is kept. */
const comparisonKey = (key: string, readerId: string): string => `${key}:second:${readerId}`;

/** Forget how far an entry was compared, with every second reader. It is
 *  called when the entry's cached rows are dropped, so the next read compares
 *  the whole range. */
function forgetComparisons(key: string): void {
    const prefix = `${key}:second:`;
    for (const k of [...comparedTo.keys()]) if (k.startsWith(prefix)) comparedTo.delete(k);
    if (secondReader !== null) idbDelete(comparisonKey(key, secondReader.id)).catch(() => { });
}

/** Set the second reader, or none. The same service under a new client keeps
 *  what was found with it; another reader, or none, forgets every
 *  disagreement found with the one before: each is compared on its own. */
export function setSecondHistoryReader(next: SecondHistoryReader | null): void {
    if (secondReader !== null && next !== null && secondReader.id === next.id) {
        secondReader = next;
        return;
    }
    if (secondReader === null && next === null) return;
    secondReader = next;
    comparisons.clear();
    if (disagreements.size > 0) {
        disagreements.clear();
        disagreementsChanged();
    }
}

/** Every disagreement found with the present second reader; the same array
 *  until one is found or forgotten. */
// lint-allow-duplicate-symbol: the cache's own getter; `useHistoryDisagreements` is the React subscription over it
export function historyDisagreements(): readonly HistoryDisagreement[] {
    return disagreementSnapshot;
}

/** Call `listener` whenever the disagreements change. Returns the unsubscribe. */
export function subscribeHistoryDisagreements(listener: () => void): () => void {
    disagreementListeners.add(listener);
    return () => {
        disagreementListeners.delete(listener);
    };
}

/** A log's identity and content: its place (block, transaction, index), the
 *  block's hash, and what it says (its emitter, topics and data), so two
 *  services that place a log alike and give it other contents disagree. */
const logKey = (l: CachedLog): string => {
    const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : String(v));
    const topics = Array.isArray(l.topics) ? (l.topics as unknown[]).map(lower).join(",") : "";
    return [l.blockNumber, lower(l.blockHash), lower(l.transactionHash), l.logIndex, lower(l.address), topics, lower(l.data)].join(":");
};

/** True when `client` answers `eth_chainId` with `chainId`; false otherwise. */
async function servesChain(client: SecondHistoryReaderClient, chainId: number): Promise<boolean> {
    try {
        return (await client.getChainId()) === chainId;
    } catch {
        return false;
    }
}

async function idbDelete(key: string): Promise<void> {
    try {
        const db = await openDB();
        await new Promise<void>((resolve) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).delete(key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
    } catch {
        // silent: the stored copy is read again and compared again
    }
}

/** The block `client` calls finalized; null when it names none or cannot answer. */
async function finalizedBlock(client: unknown): Promise<bigint | null> {
    try {
        return (await (client as SecondHistoryReaderClient).getBlock({ blockTag: "finalized" })).number ?? null;
    } catch {
        return null;
    }
}

/** How far one entry was compared with one second reader and found in
 *  agreement, kept beside the entry so a later visit compares only the blocks
 *  after it. A disagreement never moves it, so every visit finds the
 *  disagreement again. */
async function idbReadComparedTo(key: string): Promise<bigint | null> {
    try {
        const db = await openDB();
        return new Promise((resolve) => {
            const req = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
            req.onsuccess = () => {
                try {
                    resolve(req.result?.comparedTo !== undefined ? BigInt(req.result.comparedTo) : null);
                } catch {
                    resolve(null);
                }
            };
            req.onerror = () => resolve(null);
        });
    } catch {
        return null;
    }
}

async function idbWriteComparedTo(key: string, block: bigint): Promise<void> {
    try {
        const db = await openDB();
        await new Promise<void>((resolve) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).put({ comparedTo: block.toString() }, key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
    } catch {
        // silent: the range is compared again on the next visit
    }
}

/**
 * Compare one entry's rows with the second reading's, over the blocks not yet
 * compared, up to the lowest of the scan's cursor and the block each service
 * calls finalized, so a reorganisation at the head is never read as a
 * disagreement; the rows after that block are never compared. Resolves when
 * the two agree, when nothing is left to compare, and when either service
 * cannot answer: the range stays unchecked and is compared on a later read,
 * since a service that cannot answer is a different fact from one that
 * answers short. Throws `HistoryDisagreementError` when they disagree, and on
 * every later read of the entry while the second reader stays.
 */
async function compareWithSecondReader(
    r: SecondHistoryReader,
    chainId: number,
    scan: PublicClient,
    key: string,
    params: { address: `0x${string}`; event: unknown; eventName: string },
    rows: readonly CachedLog[],
    cursor: bigint | null,
): Promise<void> {
    const compareKey = comparisonKey(key, r.id);
    const known = disagreements.get(compareKey);
    if (known) throw new HistoryDisagreementError(known);
    let running = comparisons.get(compareKey);
    if (!running) {
        running = (async () => {
            if (cursor === null) return;
            // The wallet may move to another chain at any time; a reading
            // made while it served another chain is no reading of this one.
            if (!(await servesChain(r.client, chainId))) return;
            const stored = comparedTo.get(compareKey) ?? (await idbReadComparedTo(compareKey));
            // A mark above the entry's cursor belongs to a chain before a reset.
            const done = stored !== null && stored <= cursor ? stored : null;
            const fromBlock = done === null ? deploymentBlock() : done + 1n;
            const [scanFinal, secondFinal] = await Promise.all([finalizedBlock(scan), finalizedBlock(r.client)]);
            if (scanFinal === null || secondFinal === null) return;
            const toBlock = [cursor, scanFinal, secondFinal].reduce((a, b) => (a < b ? a : b));
            if (fromBlock > toBlock) return;
            let secondRows: CachedLog[];
            try {
                secondRows = await getLogsAdaptive(r.client, {
                    address: params.address,
                    event: params.event as PublicGetLogsParams["event"],
                    fromBlock,
                    toBlock,
                });
            } catch {
                return;
            }
            if (!(await servesChain(r.client, chainId))) return;
            const scanRows = rows.filter((l) => {
                if (l.blockNumber === null || l.blockNumber === undefined) return false;
                const b = BigInt(l.blockNumber);
                return b >= fromBlock && b <= toBlock;
            });
            const report = checkEndpointLogAgreement(
                { fromBlock, toBlock },
                [
                    { endpoint: "page", events: scanRows },
                    { endpoint: "second", events: secondRows },
                ],
                logKey,
            );
            // A reader replaced or dropped while this ran (another chain,
            // another wallet, the page left): its answer is not this one's.
            if (secondReader !== r) return;
            if (report.verdict === "diverge") {
                disagreements.set(compareKey, { contract: params.address, eventName: params.eventName, report });
                unpersisted.add(key);
                idbDelete(key).catch(() => { });
                disagreementsChanged();
                return;
            }
            comparedTo.set(compareKey, toBlock);
            idbWriteComparedTo(compareKey, toBlock).catch(() => { });
        })();
        comparisons.set(compareKey, running);
        const settled = () => comparisons.delete(compareKey);
        running.then(settled, settled);
    }
    await running;
    const found = disagreements.get(compareKey);
    if (found) throw new HistoryDisagreementError(found);
}

// ---------------------------------------------------------------------------
// Transaction receipts — the logs of one transaction, keyed by its hash
// ---------------------------------------------------------------------------

/** A receipt's logs and the block that holds it. The block hash is the
 *  freshness check: a devnet restarted from genesis replays the same
 *  transaction hashes into new blocks, and a cached receipt whose block hash
 *  differs from the one the caller holds is read again. */
interface ReceiptEntry {
    blockHash: Hex | null;
    logs: CachedLog[];
}

const receiptMem = new Map<string, ReceiptEntry>();
const receiptInflight = new Map<string, Promise<ReceiptEntry>>();

function receiptKey(chainId: number, transactionHash: Hex): string {
    return `${chainId}:receipt:${transactionHash.toLowerCase()}`;
}

async function idbReadReceipt(key: string): Promise<ReceiptEntry | null> {
    try {
        const db = await openDB();
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readonly");
            const req = tx.objectStore(STORE).get(key);
            req.onsuccess = () => {
                const val = req.result;
                if (!val) {
                    resolve(null);
                    return;
                }
                try {
                    resolve({ blockHash: (val.blockHash ?? null) as Hex | null, logs: JSON.parse(val.logs, reviver) });
                } catch {
                    resolve(null);
                }
            };
            req.onerror = () => resolve(null);
        });
    } catch {
        return null;
    }
}

async function idbWriteReceipt(key: string, entry: ReceiptEntry): Promise<void> {
    try {
        const db = await openDB();
        await new Promise<void>((resolve) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).put({ logs: JSON.stringify(entry.logs, replacer), blockHash: entry.blockHash }, key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
    } catch {
        // silent — cache miss is fine
    }
}

/**
 * The logs of one transaction's receipt, read once per transaction hash and
 * cached in memory and IndexedDB beside the event logs. `blockHash` is the
 * block the caller's own log names; a cached receipt from another block is
 * read again, and a receipt the endpoint places in another block throws.
 * `read.view`: the view the caller's log was scanned through, which the
 * receipt is read through. A receipt that cannot be read throws — the caller
 * decides what its absence means.
 */
export async function cachedGetReceiptLogs(
    chainId: number,
    params: { transactionHash: Hex; blockHash: Hex | null },
    read: Pick<HistoryRead, "view">,
): Promise<CachedLog[]> {
    const key = receiptKey(chainId, params.transactionHash);
    const fresh = (entry: ReceiptEntry | null | undefined): entry is ReceiptEntry =>
        !!entry && (params.blockHash === null || hexEqual(entry.blockHash, params.blockHash));

    const held = receiptMem.get(key);
    if (fresh(held)) return held.logs;
    const existing = receiptInflight.get(key);
    if (existing) return (await existing).logs;

    const promise = (async (): Promise<ReceiptEntry> => {
        const stored = await idbReadReceipt(key);
        if (fresh(stored)) return stored;
        const receipt = await read.view.client.getTransactionReceipt({ hash: params.transactionHash });
        // The receipt answers for the block the caller's log names, or for none.
        if (params.blockHash !== null && !hexEqual(receipt.blockHash, params.blockHash)) {
            throw new Error(`The receipt of ${params.transactionHash} is in block ${receipt.blockHash}, not in ${params.blockHash}.`);
        }
        const entry: ReceiptEntry = { blockHash: receipt.blockHash, logs: receipt.logs as unknown as CachedLog[] };
        idbWriteReceipt(key, entry).catch(() => { });
        return entry;
    })();
    receiptInflight.set(key, promise);
    try {
        const entry = await promise;
        receiptMem.set(key, entry);
        return entry.logs;
    } finally {
        receiptInflight.delete(key);
    }
}
