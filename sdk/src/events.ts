/**
 * @figaro-protocol/sdk — Event Parser
 *
 * Decodes raw EVM logs into typed Figaro event objects.
 * Stateless — takes logs in, returns structured data out.
 *
 * The order and process events have two emitters, one per resolution path:
 * `FigaroCore` (direct) and `FigaroBatchVerifier` (batched), with the same
 * event shapes and topics, so a reader filters by address and folds both —
 * `fetchCoreEvents` for orders and processes, `fetchAttestationRecords` for
 * attestations (docs/SCALING_STRATEGY.md § "A reader must fold BOTH").
 *
 * Usage:
 *   const logs = await client.getLogs({ address: coreAddr, ... });
 *   const events = parseOrderCommittedLogs(logs);
 */

import { compareChainOrder, hexEqual, isAddressHex } from "./types.js";
import { errorChain } from "./contractRefusal.js";
import { type Abi, type AbiEvent, type PublicClient, type Log, decodeEventLog } from "viem";
import { CORE_ABI, ATTESTATION_COORDINATOR_ABI, EV_ORDER_COMMITTED, EV_ORDER_RESOLVED } from "./abis.js";
import type {
    Hex,
    Address,
    OrderCommittedEvent,
    OrderResolvedEvent,
    ProcessResolvedEvent,
    AttestationEvent,
    FigaroAddresses,
} from "./types.js";
import { sleep } from "./sleep.js";

// ── Log decoders ────────────────────────────────────────────────────────────

/** Where a decoded log stands on the chain. */
export interface LogPosition {
    blockNumber: number;
    logIndex: number;
    transactionHash: Hex | null;
}

/** One log an ABI decodes: its event's name and arguments, the log, and where
 *  it stands. */
export interface DecodedLog {
    eventName: string;
    args: Record<string, unknown>;
    log: Log;
    at: LogPosition;
}

/**
 * THE decoder under every log reader of the SDK: each log `abi` decodes, in
 * the order given. A log no event of `abi` matches is passed over: an event
 * of the contract the reader does not read, or another contract's log.
 */
export function decodeLogs(logs: readonly Log[], abi: Abi): DecodedLog[] {
    const out: DecodedLog[] = [];
    for (const log of logs) {
        let decoded: { eventName: string; args: unknown };
        try {
            decoded = decodeEventLog({ abi, data: log.data, topics: log.topics });
        } catch {
            continue;
        }
        out.push({
            eventName: decoded.eventName,
            args: (decoded.args ?? {}) as Record<string, unknown>,
            log,
            at: {
                blockNumber: Number(log.blockNumber ?? 0),
                logIndex: Number(log.logIndex ?? 0),
                transactionHash: (log.transactionHash ?? null) as Hex | null,
            },
        });
    }
    return out;
}

export function parseOrderCommittedLogs(logs: Log[]): OrderCommittedEvent[] {
    return decodeLogs(logs, CORE_ABI).filter((d) => d.eventName === "OrderCommitted").map(({ args: a, at }) => ({
        orderHash: a.orderHash as Hex,
        processId: a.processId as Hex,
        buyer: a.buyer as Address,
        seller: a.seller as Address,
        token: a.token as Address,
        payment: a.payment as bigint,
        runningTotal: a.runningTotal as bigint,
        checkoutHash: a.checkoutHash as Hex,
        salt: a.salt as bigint,
        commitDeadline: a.commitDeadline as bigint,
        ...at,
    }));
}

export function parseOrderResolvedLogs(logs: Log[]): OrderResolvedEvent[] {
    return decodeLogs(logs, CORE_ABI).filter((d) => d.eventName === "OrderResolved").map(({ args: a, at }) => ({
        orderHash: a.orderHash as Hex,
        processId: a.processId as Hex,
        sellerPayout: a.sellerPayout as bigint,
        buyerPayout: a.buyerPayout as bigint,
        ...at,
    }));
}

export function parseProcessResolvedLogs(logs: Log[]): ProcessResolvedEvent[] {
    return decodeLogs(logs, CORE_ABI).filter((d) => d.eventName === "ProcessResolved").map(({ args: a, at }) => ({
        processId: a.processId as Hex,
        buyer: a.buyer as Address,
        orderCount: a.orderCount as bigint,
        ...at,
    }));
}

/** The two resolution universes an attestation anchor can come from:
 *  "direct" = the coordinator's own emission, re-verifiable from calldata;
 *  "batch" = the batch verifier's re-emission, proved once inside a batch. */
export type ResolutionUniverse = "direct" | "batch";

/** An attestation record with its RESOLUTION UNIVERSE named. The two emitters
 *  share one topic hash (`FigaroBatchVerifier.Attestation` deliberately
 *  mirrors the coordinator's), so the EMITTING ADDRESS is the only thing that
 *  says which universe a row came from — direct = re-verifiable from
 *  calldata, batch = proved once inside a batch. The tag preserves that
 *  evidentiary difference through the fold. */
export type UniverseAttestationEvent = AttestationEvent & { universe: ResolutionUniverse };

/**
 * The pure fold under `fetchAttestationRecords`: tag each already-fetched
 * stream with its universe and merge in (blockNumber, logIndex) order. The emitters
 * share one topic hash, so the caller's ADDRESS-FILTERED fetch is what
 * separates the streams — this fold only preserves that separation.
 */
export function tagAttestationUniverses(directLogs: Log[], batchLogs: Log[]): UniverseAttestationEvent[] {
    const out: UniverseAttestationEvent[] = [];
    for (const ev of parseAttestationLogs(directLogs)) out.push({ ...ev, universe: "direct" });
    for (const ev of parseAttestationLogs(batchLogs)) out.push({ ...ev, universe: "batch" });
    return out.sort(compareChainOrder);
}

/**
 * Fetch attestations from BOTH resolution universes — the coordinator (direct
 * path) and, when a batch verifier is configured, its re-emissions — each
 * stream fetched ADDRESS-FILTERED and tagged, never merged blind
 * (docs/SCALING_STRATEGY.md § "A reader must fold BOTH": a reader that
 * watches only the coordinator under-reports everything that scaled).
 * Returned in (blockNumber, logIndex) order across both streams. Its sibling
 * `fetchCoreEvents` folds the same two paths for the order and process
 * events, which the verifier emits under the Core's own shapes. `toBlock:
 * "latest"` is resolved once, so both streams are read over one range.
 */
export async function fetchAttestationRecords(
    client: PublicClient,
    addresses: FigaroAddresses,
    fromBlock: bigint = 0n,
    toBlock: bigint | "latest" = "latest",
    chunkSize?: bigint,
): Promise<UniverseAttestationEvent[]> {
    const range = { fromBlock, toBlock: await resolveToBlock(client, toBlock), chunkSize };
    const directLogs = await fetchOptionalLogs(client, addresses.attestationCoordinator, range);
    const batchLogs = await fetchBatchLogs(client, addresses, range);
    return tagAttestationUniverses(directLogs, batchLogs);
}

/** The chunked logs of `address` over `range`; none when no address is
 *  configured. */
export async function fetchOptionalLogs(
    client: PublicClient,
    address: Address | undefined,
    range: { fromBlock: bigint; toBlock: bigint | "latest"; chunkSize?: bigint },
): Promise<Log[]> {
    return address ? fetchLogsChunked(client, { address, ...range }) : [];
}

/** Every batch verifier a deployment's readers read: the live one, then
 *  those it replaced (`retiredBatchVerifiers`). A process committed through a
 *  replaced verifier stays there until its buyer resolves it, so a reader
 *  that left one out would lose that process and the bonds locked in it from
 *  sight. Each verifier derives its process ids under its own EIP-712 domain,
 *  so no id stands on two of them. */
export function batchVerifiersOf(
    addresses: Pick<FigaroAddresses, "batchVerifier" | "retiredBatchVerifiers">,
): Address[] {
    const seen = new Set<string>();
    // A record edited by hand can hold anything here: an entry that is not an
    // address, or a list that is not one, names no verifier to read.
    const replaced: unknown[] = Array.isArray(addresses.retiredBatchVerifiers) ? addresses.retiredBatchVerifiers : [];
    return [addresses.batchVerifier, ...replaced].filter((address): address is Address => {
        if (!isAddressHex(address) || seen.has(address.toLowerCase())) return false;
        seen.add(address.toLowerCase());
        return true;
    });
}

/** The chunked logs of every batch verifier of `addresses` over `range`,
 *  each read address-filtered; none when the deployment names no verifier. */
async function fetchBatchLogs(
    client: PublicClient,
    addresses: Pick<FigaroAddresses, "batchVerifier" | "retiredBatchVerifiers">,
    range: { fromBlock: bigint; toBlock: bigint | "latest"; chunkSize?: bigint },
): Promise<Log[]> {
    const logs: Log[] = [];
    for (const verifier of batchVerifiersOf(addresses)) logs.push(...(await fetchLogsChunked(client, { address: verifier, ...range })));
    return logs;
}

export function parseAttestationLogs(logs: Log[]): AttestationEvent[] {
    return decodeLogs(logs, ATTESTATION_COORDINATOR_ABI).filter((d) => d.eventName === "Attestation").map(({ args: a, at }) => ({
        orderHash: a.orderHash as Hex,
        processId: a.processId as Hex,
        attester: a.attester as Address,
        clauseId: a.clauseId as Hex,
        stage: Number(a.stage),
        contentRef: a.contentRef as Hex,
        ...at,
    }));
}



// ── Chunked log fetch ────────────────────────────────────────────────────────

/**
 * Default chunk size for `fetchLogsChunked` — comfortably under the 10k-block
 * range cap common on public RPC providers (some cap by result count
 * instead; `chunkSize` is a per-call override for those).
 */
export const DEFAULT_LOG_CHUNK_SIZE = 9_500n;

/** The full text of one error, so viem's wrapping never hides the node's words. */
function errorText(err: unknown): string {
    return err instanceof Error
        ? `${err.message} ${(err as { details?: string }).details ?? ""} ${(err as { shortMessage?: string }).shortMessage ?? ""}`
        : String(err);
}

/**
 * A node answering from a backend that no longer holds the range's logs.
 * publicnode's keyless Sepolia endpoint balances `eth_getLogs` across
 * backends, some of them pruned: the same request answers
 * `{"code":4444,"message":"pruned history unavailable"}` on roughly two calls
 * in three for any range more than a few thousand blocks deep, and the logs on
 * the next. The answer is the backend's, never the range's, so the same
 * request is asked again. Matched on the code and on the full error text, so
 * viem's wrapping never hides it.
 */
function isPrunedHistoryError(err: unknown): boolean {
    return errorChain(err).some((e) =>
        (e as { code?: unknown } | null)?.code === 4444 || /pruned history/i.test(errorText(e)));
}

/**
 * A node refusing the request for its rate, never for its range: HTTP 429
 * (viem's `HttpRequestError` carries `status`), or a JSON-RPC body saying so
 * ("Rate limit exceeded", "Too Many Requests"). The keyless public node
 * answers it when several readers share it; the same request succeeds once
 * the reader waits, so it is asked again after a growing pause.
 */
function isRateLimitError(err: unknown): boolean {
    return errorChain(err).some((e) => {
        const { status, code } = (e ?? {}) as { status?: unknown; code?: unknown };
        if (status === 429 || code === 429) return true;
        return /rate.?limit|too many requests|status:? 429/i.test(errorText(e));
    });
}

/** How many times one sub-range is asked of a node answering
 *  `isPrunedHistoryError`: at one success in three per call (measured on
 *  publicnode), twenty-four asks leave about one sub-range in sixteen thousand
 *  unread. */
export const PRUNED_HISTORY_ATTEMPTS = 24;

/** How many times one sub-range is asked of a node answering
 *  `isRateLimitError`: the pauses below sum to about half a minute. */
export const RATE_LIMIT_ATTEMPTS = 8;

/** The pause before the next ask of the same sub-range. */
const prunedHistoryDelayMs = (attempt: number): number => Math.min(100 * attempt, 1_000);

/** The pause before the next ask after a rate limit: doubling from half a
 *  second to eight, with jitter so readers refused together do not ask
 *  together again. */
const rateLimitDelayMs = (attempt: number): number =>
    Math.min(500 * 2 ** (attempt - 1), 8_000) * (0.5 + Math.random() / 2);

/** Which of the node's answers a retry is for. */
export type LogReadRetryKind = "pruned-history" | "rate-limit";

/**
 * Whether a failed `eth_getLogs` is asked again, and how: the answer's kind,
 * the attempt budget and the pause before each next ask, for an answer that
 * is the node's state rather than the request's (pruned history, a rate
 * limit); `null` for every other error, which propagates. A reader counts its
 * asks per `kind`, so a run of one kind never spends the other's budget or
 * lengthens its pause. One rule for every log reader — the SDK's
 * `fetchLogsChunked` and the frontend's (`frontend/lib/core/eventCache.ts`).
 */
export function logReadRetry(err: unknown): { kind: LogReadRetryKind; attempts: number; delayMs: (attempt: number) => number } | null {
    if (isPrunedHistoryError(err)) return { kind: "pruned-history", attempts: PRUNED_HISTORY_ATTEMPTS, delayMs: prunedHistoryDelayMs };
    if (isRateLimitError(err)) return { kind: "rate-limit", attempts: RATE_LIMIT_ATTEMPTS, delayMs: rateLimitDelayMs };
    return null;
}

/** The refusal of a node's answer that holds a log of another contract than the
 *  one asked about (`fetchLogsChunked`). It is no answer about the range, so a
 *  reader that narrows its range on an error does not narrow it on this one. */
export class ForeignLogError extends Error {
    constructor(asked: Address, log: Log) {
        super(`fetchLogsChunked: the node answered a log query for ${asked} with a log from ${log.address} (block ${log.blockNumber}) — refusing its answer`);
        this.name = "ForeignLogError";
    }
}

/**
 * The last block of a read: `toBlock` itself, or the chain's latest block,
 * asked now, for `"latest"`. A fetcher that reads several contracts asks it
 * once and reads them all up to that block, so a block mined between two of
 * its reads is in none of them.
 */
export async function resolveToBlock(client: Pick<PublicClient, "getBlockNumber">, toBlock: bigint | "latest"): Promise<bigint> {
    return toBlock === "latest" ? client.getBlockNumber() : toBlock;
}

/**
 * `client.getLogs` in sequential sub-ranges of at most `chunkSize` blocks,
 * concatenated in block order.
 *
 * Every bulk fetcher in this SDK (`fetchCoreEvents`, `fetchDiscoveryEvents`) used to
 * issue ONE unchunked `getLogs` over the full range — fine on a local devnet,
 * but public RPC providers commonly cap a single call's block range (10k
 * blocks, or a result-count limit), so an integrator's first wide-range read
 * against a real deployment simply fails. A sub-range the node answers with
 * pruned history or a rate limit is asked again, up to the budget
 * `logReadRetry` names (`PRUNED_HISTORY_ATTEMPTS`, `RATE_LIMIT_ATTEMPTS`),
 * each kind counted on its own; every other error propagates.
 *
 * A node can also answer a sub-range short with no error: a public endpoint
 * is a fleet whose backends can omit logs, never invent them. `asks` has each
 * sub-range asked more than once and says which answer is kept.
 *
 * `toBlock: "latest"` is resolved once via `getBlockNumber` so every
 * sub-range chunks against the same snapshot instead of a moving target.
 */
export async function fetchLogsChunked(
    client: PublicClient,
    params: {
        address: Address;
        fromBlock: bigint;
        toBlock: bigint | "latest";
        chunkSize?: bigint;
        /** The events to ask for: each query then filters by their topic,
         *  so the node returns no other log of the contract. Omitted, every
         *  log of the contract is returned. */
        events?: readonly AbiEvent[];
        /** The pause before the next ask of a sub-range answered with pruned
         *  history or a rate limit, by attempt (default: `logReadRetry`'s). */
        retryDelayMs?: (attempt: number) => number;
        /** How often each sub-range is asked, and the answer kept (default:
         *  once). `count` is the most asks of one sub-range. `"first-non-empty"`
         *  asks again only while the answer is empty and keeps the first that
         *  is not, so a sub-range that holds logs costs one ask. `"fullest"`
         *  makes every ask and keeps the answer with the most logs, so an
         *  answer that is short but not empty is replaced by a fuller one. */
        asks?: { count: number; keep: "first-non-empty" | "fullest" };
    },
): Promise<Log[]> {
    const chunkSize = params.chunkSize ?? DEFAULT_LOG_CHUNK_SIZE;
    if (chunkSize <= 0n) throw new Error("fetchLogsChunked: chunkSize must be positive");
    const asks = params.asks ?? { count: 1, keep: "first-non-empty" as const };
    if (!Number.isInteger(asks.count) || asks.count < 1) throw new Error("fetchLogsChunked: asks.count must be a whole number of at least 1");
    if (asks.keep !== "first-non-empty" && asks.keep !== "fullest") throw new Error("fetchLogsChunked: asks.keep must be \"first-non-empty\" or \"fullest\"");

    const resolvedToBlock = await resolveToBlock(client, params.toBlock);

    const retryAttempts = new Map<LogReadRetryKind, number>();
    /** One answer for a sub-range: asked again on pruned history or a rate
     *  limit within the budget, and refused when it holds a foreign log. */
    const answerFor = async (from: bigint, to: bigint): Promise<Log[]> => {
        for (;;) {
            let chunk: Log[];
            try {
                chunk = params.events
                    ? await client.getLogs({ address: params.address, events: params.events, fromBlock: from, toBlock: to })
                    : await client.getLogs({ address: params.address, fromBlock: from, toBlock: to });
            } catch (err) {
                const retry = logReadRetry(err);
                if (!retry) throw err;
                const attempt = (retryAttempts.get(retry.kind) ?? 0) + 1;
                retryAttempts.set(retry.kind, attempt);
                if (attempt >= retry.attempts) throw err;
                const delayMs = (params.retryDelayMs ?? retry.delayMs)(attempt);
                await sleep(delayMs);
                continue;
            }
            retryAttempts.clear();
            // The query names one contract. A log from any other is the node's
            // error, never data: the parsers decode by topic and would read
            // another contract's event as this one's.
            for (const log of chunk) {
                if (!hexEqual(log.address, params.address)) throw new ForeignLogError(params.address, log);
            }
            return chunk;
        }
    };

    const logs: Log[] = [];
    let from = params.fromBlock;
    while (from <= resolvedToBlock) {
        const to = from + chunkSize - 1n < resolvedToBlock ? from + chunkSize - 1n : resolvedToBlock;
        let chunk = await answerFor(from, to);
        for (let asked = 1; asked < asks.count && (asks.keep === "fullest" || chunk.length === 0); asked++) {
            const again = await answerFor(from, to);
            if (again.length > chunk.length) chunk = again;
        }
        logs.push(...chunk);
        from = to + 1n;
    }
    return logs;
}

// ── Bulk fetch helpers ──────────────────────────────────────────────────────

/**
 * Fetch the order and process events of BOTH resolution paths from the given
 * block range and return them parsed and typed: `FigaroCore`'s (the direct
 * path) and, when `addresses.batchVerifier` is set, `FigaroBatchVerifier`'s
 * (the batched path), which emits the Core's own `OrderCommitted`,
 * `OrderResolved` and `ProcessResolved` — same fields, same topics — for
 * every commit and resolution a batch carries. Each address is fetched
 * address-filtered and chunked. Every returned list is in chain order (block
 * number, then log index), whatever order the node answered in. A batched
 * order's id is derived under the verifier's EIP-712 domain, so the two paths'
 * ids never coincide.
 * This is the primary entry point for agents bootstrapping state.
 *
 * `chunkSize` overrides `DEFAULT_LOG_CHUNK_SIZE` for providers with a
 * different (or no) block-range cap — see `fetchLogsChunked`. `toBlock:
 * "latest"` is resolved once, so both addresses are read over one range.
 */
export async function fetchCoreEvents(
    client: PublicClient,
    addresses: FigaroAddresses,
    fromBlock: bigint = 0n,
    toBlock: bigint | "latest" = "latest",
    chunkSize?: bigint,
) {
    const range = { fromBlock, toBlock: await resolveToBlock(client, toBlock), chunkSize };
    const coreLogs = await fetchOptionalLogs(client, addresses.core, range);
    const batchLogs = await fetchBatchLogs(client, addresses, range);
    const logs = [...coreLogs, ...batchLogs].sort(compareChainOrder);

    return {
        orderCommitted: parseOrderCommittedLogs(logs),
        orderResolved: parseOrderResolvedLogs(logs),
        processResolved: parseProcessResolvedLogs(logs),
    };
}

/** Whether one process has resolved, read from chain state. */
export interface ProcessResolvedState {
    processId: Hex;
    /** True once the buyer's resolution of the process is on chain. */
    resolved: boolean;
    /** Block of the process's `ProcessResolved` event, or null when it is
     *  not resolved or its event lies outside the scanned range. */
    resolvedBlock: number | null;
}

/**
 * For each process id, whether the process has resolved, on either path.
 *
 * The direct path is read from `FigaroCore.processes(id)`: a process the Core
 * knows (`rootBuyer` non-zero) has resolved exactly when its
 * `activeOrderCount` is zero, since commit opens a process with one active
 * order and only `resolveProcess` sets the count to zero. The getter is the
 * authority there: a log claiming the resolution of a process the getter
 * shows open is ignored. The batch path keeps no per-process getter (its
 * state is a root), so a process the Core does not know is resolved exactly
 * when a batch verifier of the deployment, the live one or one it replaced
 * (`batchVerifiersOf`), emitted its `ProcessResolved` in the range; without
 * a configured verifier such a process reads as not resolved.
 *
 * `resolvedBlock` comes from the `ProcessResolved` event of the path that
 * holds the process, each emitter read address-filtered over
 * `[fromBlock, toBlock]` — pass the deployment record's `deploymentBlock`.
 * It lets a reader compare the resolution with another commit's block. A
 * process the getter shows resolved whose event lies before `fromBlock`
 * returns `resolved: true, resolvedBlock: null`.
 */
export async function fetchProcessesResolved(
    client: PublicClient,
    addresses: FigaroAddresses,
    processIds: readonly Hex[],
    fromBlock: bigint = 0n,
    toBlock: bigint | "latest" = "latest",
    chunkSize?: bigint,
): Promise<ProcessResolvedState[]> {
    const states = await Promise.all(processIds.map((processId) => readCoreProcess(client, addresses.core, processId)));
    const onCore = states.map(([rootBuyer]) => BigInt(rootBuyer) !== 0n);

    const range = { fromBlock, toBlock: await resolveToBlock(client, toBlock), chunkSize };
    const resolvedBlocks = (logs: Log[]): Map<string, number> => {
        const out = new Map<string, number>();
        for (const e of parseProcessResolvedLogs(logs)) out.set(e.processId.toLowerCase(), e.blockNumber);
        return out;
    };
    const coreBlocks = resolvedBlocks(await fetchOptionalLogs(client, addresses.core, range));
    const batchBlocks = onCore.every(Boolean) ? new Map<string, number>() : resolvedBlocks(await fetchBatchLogs(client, addresses, range));

    return processIds.map((processId, i) => {
        const key = processId.toLowerCase();
        if (onCore[i]) {
            const resolved = states[i][3] === 0n;
            return { processId, resolved, resolvedBlock: resolved ? coreBlocks.get(key) ?? null : null };
        }
        const block = batchBlocks.get(key);
        return { processId, resolved: block !== undefined, resolvedBlock: block ?? null };
    });
}

// ── One process's state, on either path ────────────────────────────────────

/** The client a process read needs: the Core's getter, and the log reads
 *  `fetchLogsChunked` makes when the read falls to the batch path. Structural,
 *  so any viem client and any test stub fits. */
export interface ProcessStateReader {
    readContract(args: {
        address: `0x${string}`;
        abi: readonly unknown[];
        functionName: string;
        args?: readonly unknown[];
    }): Promise<unknown>;
}

/** Where a process read looks beyond the Core's getter. */
export interface ProcessReadOptions {
    /** The FigaroBatchVerifier. Omitted, only the direct path is read. */
    batchVerifier?: Address;
    /** The batch verifiers the deployment replaced, each read after
     *  `batchVerifier` for a process the live one does not hold. */
    retiredBatchVerifiers?: readonly Address[];
    /** The first block of the verifier's logs to read: the deployment record's
     *  `deploymentBlock`. Default 0. */
    fromBlock?: bigint;
    toBlock?: bigint | "latest";
    chunkSize?: bigint;
}

/** A process's state as the chain holds it, on the path that made it. */
export interface ProcessChainState {
    processId: Hex;
    /** The path that made the process; null when neither contract knows it,
     *  and every other field is then zero. */
    path: "direct" | "batch" | null;
    rootBuyer: Address;
    token: Address;
    /** The process's cumulative value: the sum of its landed orders' payments. */
    runningTotal: bigint;
    /** Its orders committed and not yet resolved. */
    activeOrderCount: bigint;
    /** On the batch path, the verifier that holds the process: the live one
     *  or one the deployment replaced. A resolution or an attestation of the
     *  process is signed under this verifier's domain and lands there. */
    batchVerifier?: Address;
}

/** The Core's `processes(processId)` getter: rootBuyer, token, runningTotal,
 *  activeOrderCount. */
async function readCoreProcess(
    client: ProcessStateReader,
    core: Address,
    processId: Hex,
): Promise<readonly [Address, Address, bigint, bigint]> {
    return (await client.readContract({
        address: core,
        abi: CORE_ABI,
        functionName: "processes",
        args: [processId],
    })) as readonly [Address, Address, bigint, bigint];
}

/**
 * One process's `rootBuyer`, `token`, `runningTotal` and `activeOrderCount`,
 * whichever path made it.
 *
 * The Core's `processes(id)` getter is asked first. A process it knows
 * (`rootBuyer` non-zero) is a direct one, and the getter is its answer. The
 * two paths share no state, so for a batched process the getter answers zeros
 * for good, and the verifier keeps no getter. When `options.batchVerifier` is
 * given, such a process is read from that verifier's, and then from each
 * replaced verifier's (`options.retiredBatchVerifiers`), own `OrderCommitted` and
 * `OrderResolved` logs for its id: the root buyer and the token are its orders'
 * (every order carries both), the running total is the largest its orders
 * carry (each order adds a non-zero payment, so that is the latest), and the
 * active count is its committed orders less those resolved. The logs are read
 * through `fetchLogsChunked` over `[fromBlock, toBlock]`.
 *
 * The state read is the landed one. An order a relay holds and has not landed
 * is not on the chain, so it is in neither answer.
 */
export async function readProcessState(
    client: ProcessStateReader,
    core: Address,
    processId: Hex,
    options: ProcessReadOptions = {},
): Promise<ProcessChainState> {
    const [rootBuyer, token, runningTotal, activeOrderCount] = await readCoreProcess(client, core, processId);
    const onCore = { processId, rootBuyer, token, runningTotal, activeOrderCount };
    if (BigInt(rootBuyer) !== 0n) return { ...onCore, path: "direct" };
    for (const verifier of batchVerifiersOf(options)) {
        const logs = await fetchLogsChunked(client as unknown as PublicClient, {
            address: verifier,
            fromBlock: options.fromBlock ?? 0n,
            toBlock: options.toBlock ?? "latest",
            chunkSize: options.chunkSize,
            events: [EV_ORDER_COMMITTED, EV_ORDER_RESOLVED],
        });
        const committed = parseOrderCommittedLogs(logs).filter((e) => hexEqual(e.processId, processId));
        if (committed.length === 0) continue;
        const resolved = new Set(
            parseOrderResolvedLogs(logs).filter((e) => hexEqual(e.processId, processId)).map((e) => e.orderHash.toLowerCase()),
        );
        const latest = committed.reduce((a, b) => (b.runningTotal > a.runningTotal ? b : a));
        const active = committed.filter((e) => !resolved.has(e.orderHash.toLowerCase())).length;
        return {
            processId,
            path: "batch",
            rootBuyer: latest.buyer,
            token: latest.token,
            runningTotal: latest.runningTotal,
            activeOrderCount: BigInt(active),
            batchVerifier: verifier,
        };
    }
    return { ...onCore, path: null };
}
