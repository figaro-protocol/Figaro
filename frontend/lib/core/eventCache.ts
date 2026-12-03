/**
 * IndexedDB-backed event log cache with incremental sync.
 *
 * On first call for a given (chainId, contract, eventName), fetches ALL
 * historical logs from block 0 (or NEXT_PUBLIC_DEPLOYMENT_BLOCK) and caches
 * them. Subsequent calls only fetch from lastSyncedBlock + 1.
 *
 * The cache is transparent to consumers — it returns the same viem Log
 * objects that publicClient.getLogs() would return. BigInt values survive
 * the IndexedDB round-trip via a tagged JSON encoding.
 *
 * This is the Level 0A indexer strategy: zero infrastructure, pure browser
 * storage, ~10–50× speedup over scanning from block 0 on every render.
 * Designed as a swap-point: replace cachedGetLogs() with a backend call
 * (Sequence, Envio, etc.) when the time comes.
 */

import { fetchLogsChunked, logReadRetry } from "@figaro-protocol/sdk";
import { getAbiItem, type Abi, type Hex, type PublicClient } from "viem";
import { hexEqual } from "@/lib/shared/evm";
import { pageRecord } from "@/lib/shared/chains";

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

function cacheKey(chainId: number, contract: string, eventName: string): string {
    return `${chainId}:${contract.toLowerCase()}:${eventName}`;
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

/**
 * Drop-in cached wrapper for publicClient.getLogs().
 *
 * Fetches ALL logs for the given (contract, event) — no arg-based filtering
 * at the RPC level. Callers filter client-side on the returned array. This
 * ensures a single cache per event type that serves all query shapes.
 */
export async function cachedGetLogs(
    client: PublicClient,
    chainId: number,
    params: {
        address: `0x${string}`;
        event: unknown;
        eventName: string;
    },
): Promise<CachedLog[]> {
    const key = cacheKey(chainId, params.address, params.eventName);

    // Coalesce concurrent requests for the same key
    const existing = inflight.get(key);
    if (existing) return existing;

    const promise = _fetchAndCache(client, chainId, key, params);
    inflight.set(key, promise);
    try {
        return await promise;
    } finally {
        inflight.delete(key);
    }
}

/**
 * `publicClient.getContractEvents` shaped over the cache: resolves the event
 * from the ABI and returns EVERY log of that event for the contract, from
 * the deployment block, adaptively chunked and cached. Callers that used to
 * pass RPC-side `args` filters filter the returned array instead — one cache
 * per (contract, event) serves every query shape (see `cachedGetLogs`).
 */
export async function cachedGetContractEvents(
    client: PublicClient,
    chainId: number,
    params: { address: `0x${string}`; abi: Abi | readonly unknown[]; eventName: string },
): Promise<CachedLog[]> {
    const event = abiEvent(params.abi, params.eventName, "cachedGetContractEvents");
    return cachedGetLogs(client, chainId, { address: params.address, event, eventName: params.eventName });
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
    //    the stale cache and re-scan from the deployment block.
    if (entry) {
        const latestBlock = await client.getBlockNumber({ cacheTime: 0 });
        if (latestBlock < entry.cursor) {
            entry = null;
            mem.delete(key);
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

    // 8. Persist (non-blocking)
    idbWrite(key, merged, newCursor).catch(() => { });

    return merged;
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
 * read again. A receipt that cannot be read throws — the caller decides what
 * its absence means.
 */
export async function cachedGetReceiptLogs(
    client: PublicClient,
    chainId: number,
    params: { transactionHash: Hex; blockHash: Hex | null },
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
        const receipt = await client.getTransactionReceipt({ hash: params.transactionHash });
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
