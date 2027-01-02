import { afterEach, describe, it, expect, vi } from "vitest";
import { type Abi, getAddress, type Log, type PublicClient } from "viem";
import { CORE_ABI, ATTESTATION_COORDINATOR_ABI } from "../src/abis.js";
import {
    fetchLogsChunked, DEFAULT_LOG_CHUNK_SIZE, fetchCoreEvents, PRUNED_HISTORY_ATTEMPTS, RATE_LIMIT_ATTEMPTS, logReadRetry, ForeignLogError,
    parseAttestationLogs, tagAttestationUniverses, fetchAttestationRecords,
    decodeLogs, parseOrderCommittedLogs, parseOrderResolvedLogs, parseProcessResolvedLogs,
} from "../src/events.js";
import { contractRefusal } from "../src/contractRefusal.js";
import { fetchDiscoveryEvents } from "../src/discovery.js";
import { FigaroContext } from "../src/agent/context.js";
import { OrderState } from "../src/types.js";
import type { Address, FigaroAddresses } from "../src/types.js";
import { logClient, noDiscoveryEvents, orderCommittedLog, orderResolvedLog, processResolvedLog, encodeEvent } from "./coreLogs.js";
import { word, upperHex } from "./hex.js";
import { BUYER, CORE, SELLER, VERIFIER, COORDINATOR, HIGH_ADDRESS } from "./parties.js";

function fakeLog(blockNumber: bigint, address: string = CORE): Log {
    return { blockNumber, address } as unknown as Log;
}

/** A contract whose address sorts below the Core's. */
const BEEF = "0x000000000000000000000000000000000000beef";

describe("fetchLogsChunked", () => {
    it.each([
        ["below", BEEF],
        ["above", HIGH_ADDRESS],
    ])("refuses a node that answers with a log of a contract whose address sorts %s the one asked for", async (_side, foreign) => {
        // The parsers decode by topic: another contract's event with the same
        // signature would read as this one's.
        const client = logClient({ logs: [fakeLog(1n), fakeLog(2n, foreign)], anyAddress: true });
        await expect(fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 5n }))
            .rejects.toThrow(new ForeignLogError(CORE, fakeLog(2n, foreign)));
    });

    it("accepts the queried address in any letter case", async () => {
        const client = logClient({ logs: [fakeLog(1n, upperHex(CORE))] });
        const logs = await fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 5n });
        expect(logs).toHaveLength(1);
    });

    it("issues one call per chunk with contiguous, non-overlapping, inclusive sub-ranges (exact boundary)", async () => {
        const client = logClient();
        await fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 25n, chunkSize: 10n });
        expect(client.getLogs).toHaveBeenCalledTimes(3);
        expect(client.getLogs).toHaveBeenNthCalledWith(1, { address: CORE, fromBlock: 0n, toBlock: 9n });
        expect(client.getLogs).toHaveBeenNthCalledWith(2, { address: CORE, fromBlock: 10n, toBlock: 19n });
        expect(client.getLogs).toHaveBeenNthCalledWith(3, { address: CORE, fromBlock: 20n, toBlock: 25n });
    });

    it("concatenates results across chunks in block order", async () => {
        const logs = [fakeLog(0n), fakeLog(9n), fakeLog(10n), fakeLog(24n), fakeLog(25n)];
        const client = logClient({ logs });
        const result = await fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 25n, chunkSize: 10n });
        expect(result).toEqual(logs);
    });

    it("respects a custom chunkSize", async () => {
        const client = logClient();
        await fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 99n, chunkSize: 25n });
        expect(client.getLogs).toHaveBeenCalledTimes(4);
        expect(client.getLogs).toHaveBeenNthCalledWith(4, { address: CORE, fromBlock: 75n, toBlock: 99n });
    });

    it("issues exactly one call when the range is smaller than one chunk (devnet behavior unchanged)", async () => {
        const client = logClient();
        await fetchLogsChunked(client, {
            address: CORE,
            fromBlock: 5n,
            toBlock: 8n,
            chunkSize: DEFAULT_LOG_CHUNK_SIZE,
        });
        expect(client.getLogs).toHaveBeenCalledTimes(1);
        expect(client.getLogs).toHaveBeenCalledWith({ address: CORE, fromBlock: 5n, toBlock: 8n });
    });

    it('resolves toBlock: "latest" once via getBlockNumber and chunks against that snapshot', async () => {
        const client = logClient({ latest: 22n });
        await fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: "latest", chunkSize: 10n });
        expect(client.getBlockNumber).toHaveBeenCalledTimes(1);
        expect(client.getLogs).toHaveBeenCalledTimes(3);
        expect(client.getLogs).toHaveBeenNthCalledWith(3, { address: CORE, fromBlock: 20n, toBlock: 22n });
    });
});

describe("fetchCoreEvents chunking", () => {
    const addresses: FigaroAddresses = { core: CORE };

    it("threads a custom chunkSize through to the underlying getLogs calls", async () => {
        const client = logClient();
        await fetchCoreEvents(client, addresses, 0n, 25n, 10n);
        expect(client.getLogs).toHaveBeenCalledTimes(3);
    });

    it("defaults to DEFAULT_LOG_CHUNK_SIZE, issuing one call on a devnet-sized range", async () => {
        const client = logClient();
        await fetchCoreEvents(client, addresses, 0n, 100n);
        expect(client.getLogs).toHaveBeenCalledTimes(1);
        expect(client.getLogs).toHaveBeenCalledWith({ address: CORE, fromBlock: 0n, toBlock: 100n });
    });
});

// ── Real logs under the two resolution paths' addresses ───────────────────

/** This file's logs: order `orderN` roots the process of the same number. */
const committed = (address: Address, orderN: number, blockNumber: bigint, logIndex: number): Log =>
    orderCommittedLog({ address, blockNumber, logIndex, transactionHash: word(0xf0 + orderN) }, { orderHash: word(orderN), processId: word(orderN) });
const resolved = (address: Address, orderN: number, blockNumber: bigint, logIndex: number): Log =>
    orderResolvedLog({ address, blockNumber, logIndex }, { orderHash: word(orderN), processId: word(orderN) });
const processResolved = (address: Address, processN: number, blockNumber: bigint, logIndex: number): Log =>
    processResolvedLog({ address, blockNumber, logIndex }, { processId: word(processN) });

describe("the resolution parsers carry each log's position", () => {
    it("parseOrderResolvedLogs and parseProcessResolvedLogs keep the log index and the transaction", () => {
        const order = { ...resolved(CORE, 1, 8n, 2), transactionHash: word(0xa1) } as Log;
        const proc = { ...processResolved(CORE, 1, 8n, 3), transactionHash: word(0xa1) } as Log;
        expect(parseOrderResolvedLogs([order, proc])).toEqual([
            { orderHash: word(1), processId: word(1), sellerPayout: 10n, buyerPayout: 20n, blockNumber: 8, logIndex: 2, transactionHash: word(0xa1) },
        ]);
        expect(parseProcessResolvedLogs([order, proc])).toEqual([
            { processId: word(1), buyer: getAddress(BUYER), orderCount: 1n, blockNumber: 8, logIndex: 3, transactionHash: word(0xa1) },
        ]);
    });

    it("parseOrderCommittedLogs reads no order from another event the Core's ABI declares", () => {
        const domainChanged = encodeEvent(CORE_ABI as Abi, CORE, "EIP712DomainChanged", {}) as unknown as Log;
        expect(parseOrderCommittedLogs([domainChanged, committed(CORE, 1, 3n, 0)]).map((e) => e.orderHash)).toEqual([word(1)]);
    });

    it("decodeLogs passes over a log its ABI does not decode, and keeps the order given", () => {
        const foreign = { ...resolved(CORE, 1, 1n, 0), topics: [word(0xee)] } as unknown as Log;
        const decoded = decodeLogs([resolved(CORE, 2, 4n, 1), foreign, committed(CORE, 3, 2n, 5)], CORE_ABI);
        expect(decoded.map((d) => [d.eventName, d.at.blockNumber, d.at.logIndex])).toEqual([
            ["OrderResolved", 4, 1],
            ["OrderCommitted", 2, 5],
        ]);
        expect(decoded[1]!.at.transactionHash).toBe(word(0xf3));
        expect(decoded[0]!.at.transactionHash).toBeNull();
    });
});

describe("fetchCoreEvents folds both resolution paths", () => {
    const LOGS = [
        committed(CORE, 1, 3n, 0),
        committed(VERIFIER, 2, 3n, 4),
        committed(VERIFIER, 3, 5n, 1),
        committed(CORE, 4, 5n, 7),
        resolved(VERIFIER, 2, 9n, 0),
        resolved(CORE, 1, 8n, 2),
    ];

    it("parses the verifier's order events beside the Core's and returns them in chain order", async () => {
        const client = logClient({ logs: LOGS });
        const events = await fetchCoreEvents(client, { core: CORE, batchVerifier: VERIFIER }, 0n);
        expect(events.orderCommitted.map((e) => e.orderHash)).toEqual([word(1), word(2), word(3), word(4)]);
        expect(events.orderCommitted.map((e) => e.blockNumber)).toEqual([3, 3, 5, 5]);
        expect(events.orderCommitted.every((e) => e.seller === SELLER && e.payment === 10n)).toBe(true);
        expect(events.orderResolved.map((e) => e.orderHash)).toEqual([word(1), word(2)]);
        // "latest" is resolved once, so both addresses are read over one range.
        expect(client.getBlockNumber).toHaveBeenCalledTimes(1);
        expect(client.getLogs).toHaveBeenCalledWith({ address: CORE, fromBlock: 0n, toBlock: 50n });
        expect(client.getLogs).toHaveBeenCalledWith({ address: VERIFIER, fromBlock: 0n, toBlock: 50n });
    });

    it("reads the Core alone when no batch verifier is configured", async () => {
        const client = logClient({ logs: LOGS });
        const events = await fetchCoreEvents(client, { core: CORE }, 0n, 50n);
        expect(client.getLogs).toHaveBeenCalledTimes(1);
        expect(client.getLogs).toHaveBeenCalledWith({ address: CORE, fromBlock: 0n, toBlock: 50n });
        expect(events.orderCommitted.map((e) => e.orderHash)).toEqual([word(1), word(4)]);
        expect(events.orderResolved.map((e) => e.orderHash)).toEqual([word(1)]);
    });

    it("returns the Core's logs in chain order when the node answers them out of it and the verifier none", async () => {
        const client = logClient({ logs: [
            committed(CORE, 3, 5n, 7),
            committed(CORE, 2, 3n, 4),
            committed(CORE, 1, 3n, 0),
            resolved(CORE, 2, 9n, 0),
            resolved(CORE, 1, 8n, 2),
            processResolved(CORE, 2, 9n, 1),
            processResolved(CORE, 1, 8n, 3),
        ] });
        const events = await fetchCoreEvents(client, { core: CORE, batchVerifier: VERIFIER }, 0n, 50n);
        expect(events.orderCommitted.map((e) => e.orderHash)).toEqual([word(1), word(2), word(3)]);
        expect(events.orderResolved.map((e) => e.orderHash)).toEqual([word(1), word(2)]);
        expect(events.processResolved.map((e) => e.processId)).toEqual([word(1), word(2)]);
    });

    it("parses the verifier's ProcessResolved beside the Core's", async () => {
        const client = logClient({ logs: [
            ...LOGS,
            processResolved(CORE, 1, 8n, 3),
            processResolved(VERIFIER, 2, 9n, 1),
        ] });
        const events = await fetchCoreEvents(client, { core: CORE, batchVerifier: VERIFIER }, 0n, 50n);
        expect(events.processResolved.map((e) => e.processId)).toEqual([word(1), word(2)]);
        expect(events.processResolved.every((e) => e.buyer === BUYER && e.orderCount === 1n)).toBe(true);
    });
});

describe("FigaroContext — a batched order is read as the direct one is", () => {
    it("reads the verifier's commit and resolution when the batch verifier is configured", async () => {
        const client = logClient({ logs: [
            committed(CORE, 1, 3n, 0),
            committed(VERIFIER, 2, 4n, 0),
            resolved(VERIFIER, 2, 9n, 0),
        ] });
        const ctx = new FigaroContext(client, { core: CORE, batchVerifier: VERIFIER });
        const synced = await ctx.sync();
        expect(synced.newCommits).toBe(2);
        expect(synced.newResolutions).toBe(1);
        expect(ctx.getOrder(word(2))!.state).toBe(OrderState.Resolved);
        expect(ctx.getOrder(word(1))!.state).toBe(OrderState.Active);
        expect(ctx.getOrdersAsSeller(SELLER).map((o) => o.orderHash).sort()).toEqual([word(1), word(2)]);
    });
});

describe("fetchLogsChunked asking a sub-range more than once (`asks`)", () => {
    /** A client whose successive answers to one range are `answers`, the last repeated. */
    function answering(answers: Log[][]) {
        let n = 0;
        const getLogs = vi.fn(async () => answers[Math.min(n++, answers.length - 1)]!);
        return { getLogs, getBlockNumber: vi.fn(async () => 0n) } as unknown as PublicClient;
    }
    const range = { address: CORE, fromBlock: 0n, toBlock: 5n };

    it("asks once by default, whatever the answer", async () => {
        const client = answering([[], [fakeLog(1n)]]);
        expect(await fetchLogsChunked(client, range)).toEqual([]);
        expect(client.getLogs).toHaveBeenCalledTimes(1);
    });

    it("first-non-empty: an empty answer is asked again, and the first answer that holds a log is kept", async () => {
        const client = answering([[], [fakeLog(1n)], [fakeLog(1n), fakeLog(2n)]]);
        expect(await fetchLogsChunked(client, { ...range, asks: { count: 3, keep: "first-non-empty" } })).toHaveLength(1);
        expect(client.getLogs).toHaveBeenCalledTimes(2);
    });

    it("first-non-empty: a short answer that is not empty is kept, in one ask", async () => {
        const client = answering([[fakeLog(1n)], [fakeLog(1n), fakeLog(2n)]]);
        expect(await fetchLogsChunked(client, { ...range, asks: { count: 2, keep: "first-non-empty" } })).toHaveLength(1);
        expect(client.getLogs).toHaveBeenCalledTimes(1);
    });

    it("first-non-empty: a range empty on every ask is empty, after exactly `count` asks", async () => {
        const client = answering([[]]);
        expect(await fetchLogsChunked(client, { ...range, asks: { count: 2, keep: "first-non-empty" } })).toEqual([]);
        expect(client.getLogs).toHaveBeenCalledTimes(2);
    });

    it("fullest: every ask is made, and a short answer that is not empty is replaced by a fuller one", async () => {
        const full = [fakeLog(1n), fakeLog(2n)];
        for (const answers of [[[fakeLog(1n)], full, []], [full, [fakeLog(1n)], []], [[], [], full]]) {
            const client = answering(answers);
            expect(await fetchLogsChunked(client, { ...range, asks: { count: 3, keep: "fullest" } })).toEqual(full);
            expect(client.getLogs).toHaveBeenCalledTimes(3);
        }
    });

    it("fullest: of two answers with as many logs, the first is kept", async () => {
        const client = answering([[fakeLog(1n)], [fakeLog(2n)]]);
        expect(await fetchLogsChunked(client, { ...range, asks: { count: 2, keep: "fullest" } })).toEqual([fakeLog(1n)]);
    });

    it("asks each sub-range on its own", async () => {
        const client = logClient({ logs: [fakeLog(12n)] });
        await fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 19n, chunkSize: 10n, asks: { count: 2, keep: "first-non-empty" } });
        // The empty first sub-range twice, the second once.
        expect((client.getLogs as ReturnType<typeof vi.fn>).mock.calls.map(([q]) => (q as { fromBlock: bigint }).fromBlock)).toEqual([0n, 0n, 10n]);
    });

    it("refuses a foreign log in any of the answers, a later one included", async () => {
        const client = answering([[], [fakeLog(1n, BEEF)]]);
        await expect(fetchLogsChunked(client, { ...range, asks: { count: 2, keep: "fullest" } })).rejects.toThrow(/with a log from/);
    });

    it("refuses a count below one, a fraction, and an unknown rule", async () => {
        const client = answering([[]]);
        await expect(fetchLogsChunked(client, { ...range, asks: { count: 0, keep: "fullest" } })).rejects.toThrow(/asks\.count/);
        await expect(fetchLogsChunked(client, { ...range, asks: { count: 1.5, keep: "fullest" } })).rejects.toThrow(/asks\.count/);
        for (const keep of ["all", "longest"]) {
            await expect(fetchLogsChunked(client, { ...range, asks: { count: 2, keep: keep as never } })).rejects.toThrow(/asks\.keep/);
        }
        expect(client.getLogs).not.toHaveBeenCalled();
    });
});
/** A client whose node answers `failures` errors first, then the logs in range. */
const failingThenServing = (logs: Log[], failures: number, error: () => unknown) =>
    logClient({ logs, failFirst: { times: failures, error } });
/** viem's wrapping of the node's JSON-RPC error on pruned history: the code on
 *  the error and the node's message in `details`. */
const prunedError = () => Object.assign(new Error("RPC Request failed."), { code: 4444, details: "pruned history unavailable" });
/** No pause between two asks of one sub-range. */
const noDelay = () => 0;

describe("fetchLogsChunked with a chunkSize that covers no block", () => {
    it.each([0n, -1n])("refuses chunkSize %s before it asks the node", async (chunkSize) => {
        // A node that fails on any query, so a chunkSize let through ends here
        // instead of looping.
        const client = failingThenServing([], Number.MAX_SAFE_INTEGER, () => new Error("the node was asked"));
        await expect(fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 5n, chunkSize }))
            .rejects.toThrow(/chunkSize must be positive/);
        expect(client.getLogs).not.toHaveBeenCalled();
    });
});

describe("the pause between two asks of one sub-range", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });
    const pausesOf = (error: object, attempts: number[]) =>
        attempts.map(logReadRetry(Object.assign(new Error("RPC Request failed."), error))!.delayMs);

    it("after pruned history is 100 ms times the attempt, up to one second", () => {
        expect(pausesOf({ code: 4444 }, [1, 2, 3, 11])).toEqual([100, 200, 300, 1_000]);
    });

    it.each([
        [0, [250, 500, 1_000, 2_000, 4_000, 4_000, 4_000]],
        [0.5, [375, 750, 1_500, 3_000, 6_000, 6_000, 6_000]],
    ])("after a rate limit doubles from half a second to eight, with a draw of %s as its jitter", (draw, pauses) => {
        vi.spyOn(Math, "random").mockReturnValue(draw);
        expect(pausesOf({ status: 429 }, [1, 2, 3, 4, 5, 6, 7])).toEqual(pauses);
    });

    it("is waited out before the node is asked again", async () => {
        vi.useFakeTimers();
        const client = failingThenServing([fakeLog(1n)], 1, () => Object.assign(new Error("RPC Request failed."), { code: 429 }));
        const read = fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 5n, retryDelayMs: () => 1_000 });
        await vi.advanceTimersByTimeAsync(999);
        expect(client.getLogs).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        await expect(read).resolves.toHaveLength(1);
        expect(client.getLogs).toHaveBeenCalledTimes(2);
    });
});

describe("fetchLogsChunked on a pruned-history answer (publicnode's keyless Sepolia, code 4444)", () => {
    /** Answers `failures` pruned-history errors first, then the logs in range. */
    const prunedThenServing = (allLogs: Log[], failures: number, error: () => unknown = prunedError) =>
        failingThenServing(allLogs, failures, error);

    it("recognizes the answer by its text when the code is not on the error", async () => {
        const client = prunedThenServing([fakeLog(1n)], 1, () => new Error("HTTP request failed. Details: pruned history unavailable"));
        const result = await fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 5n, retryDelayMs: noDelay });
        expect(result).toHaveLength(1);
    });

    it("gives up after PRUNED_HISTORY_ATTEMPTS asks of one sub-range and throws the node's last answer", async () => {
        const client = prunedThenServing([], Number.MAX_SAFE_INTEGER);
        await expect(fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 5n, retryDelayMs: noDelay }))
            .rejects.toMatchObject({ code: 4444 });
        expect(client.getLogs).toHaveBeenCalledTimes(PRUNED_HISTORY_ATTEMPTS);
    });

    it("propagates any other error on the first answer", async () => {
        const client = prunedThenServing([], 1, () => new Error("execution reverted"));
        await expect(fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 5n, retryDelayMs: noDelay }))
            .rejects.toThrow(/execution reverted/);
        expect(client.getLogs).toHaveBeenCalledTimes(1);
    });

    it("carries the retry into fetchCoreEvents and fetchDiscoveryEvents", async () => {
        const core = prunedThenServing([], 1);
        await expect(fetchCoreEvents(core, { core: CORE }, 0n, 25n)).resolves.toMatchObject({ orderCommitted: [] });
        expect(core.getLogs).toHaveBeenCalledTimes(2);

        const registries = prunedThenServing([], 1);
        await expect(fetchDiscoveryEvents(registries, { core: CORE, keyRegistry: CORE } as FigaroAddresses, 0n, 25n))
            .resolves.toMatchObject({ clauseRegistered: [], agreementRegistered: [], processDesignRegistered: [] });
        expect(registries.getLogs).toHaveBeenCalledTimes(2);
    });
});

describe("fetchLogsChunked on a rate-limit answer (HTTP 429, the keyless node under concurrent readers)", () => {
    /** viem's HttpRequestError for a 429: the status on the error, the
     *  node's body in `details`. */
    function http429(): Error {
        return Object.assign(new Error("HTTP request failed.\n\nStatus: 429\nDetails: Rate limit exceeded"), {
            name: "HttpRequestError", status: 429, details: "Rate limit exceeded", shortMessage: "HTTP request failed.",
        });
    }
    /** The same refusal as a JSON-RPC error body, which carries no status. */
    function rpcRateLimit(): Error {
        return Object.assign(new Error("RPC Request failed.\n\nDetails: Rate limit exceeded"), {
            name: "RpcRequestError", code: -32005, details: "Rate limit exceeded",
        });
    }

    it.each([["an HTTP 429", http429], ["a JSON-RPC rate-limit body", rpcRateLimit], ["a pruned-history answer", prunedError]])(
        "asks the same sub-range again after %s and returns its logs",
        async (_label, error) => {
            const logs = [fakeLog(3n), fakeLog(12n)];
            const client = failingThenServing(logs, 2, error);
            const result = await fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 25n, chunkSize: 10n, retryDelayMs: noDelay });
            expect(result).toEqual(logs);
            // Two refusals of the first sub-range, then the three sub-ranges.
            expect(client.getLogs).toHaveBeenCalledTimes(5);
            expect(client.getLogs).toHaveBeenNthCalledWith(1, { address: CORE, fromBlock: 0n, toBlock: 9n });
            expect(client.getLogs).toHaveBeenNthCalledWith(3, { address: CORE, fromBlock: 0n, toBlock: 9n });
            expect(client.getLogs).toHaveBeenNthCalledWith(4, { address: CORE, fromBlock: 10n, toBlock: 19n });
        },
    );

    it("gives up after RATE_LIMIT_ATTEMPTS asks of one sub-range and throws the node's last answer", async () => {
        const client = failingThenServing([], Number.MAX_SAFE_INTEGER, http429);
        await expect(fetchLogsChunked(client, { address: CORE, fromBlock: 0n, toBlock: 5n, retryDelayMs: noDelay }))
            .rejects.toMatchObject({ status: 429 });
        expect(client.getLogs).toHaveBeenCalledTimes(RATE_LIMIT_ATTEMPTS);
    });

    it("keeps a rate limit's budget and pause apart from a run of pruned-history answers before it", async () => {
        const answers: Array<() => unknown> = [...Array(10).fill(prunedError), http429];
        const getLogs = vi.fn(async () => {
            const next = answers.shift();
            if (next) throw next();
            return [fakeLog(1n)];
        });
        const client = { getLogs, getBlockNumber: vi.fn(async () => 5n) } as unknown as PublicClient;
        const pauses: number[] = [];
        const result = await fetchLogsChunked(client, {
            address: CORE, fromBlock: 0n, toBlock: 5n,
            retryDelayMs: (attempt) => { pauses.push(attempt); return 0; },
        });
        expect(result).toHaveLength(1);
        expect(getLogs).toHaveBeenCalledTimes(12);
        // The 429 is that kind's first ask, so its pause starts at attempt 1.
        expect(pauses).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1]);
    });
});

describe("logReadRetry", () => {
    it("names a retry for pruned history and for a rate limit, by code, status and text", () => {
        expect(logReadRetry(Object.assign(new Error("RPC Request failed."), { code: 4444 }))?.attempts).toBe(PRUNED_HISTORY_ATTEMPTS);
        expect(logReadRetry(new Error("Details: pruned history unavailable"))?.attempts).toBe(PRUNED_HISTORY_ATTEMPTS);
        expect(logReadRetry(Object.assign(new Error("HTTP request failed."), { status: 429 }))?.attempts).toBe(RATE_LIMIT_ATTEMPTS);
        expect(logReadRetry(new Error("HTTP request failed. Status: 429"))?.attempts).toBe(RATE_LIMIT_ATTEMPTS);
        expect(logReadRetry(new Error("Rate limit exceeded"))?.attempts).toBe(RATE_LIMIT_ATTEMPTS);
        expect(logReadRetry(new Error("429 Too Many Requests"))?.attempts).toBe(RATE_LIMIT_ATTEMPTS);
        // viem nests the transport's error under `cause`.
        const wrapped = Object.assign(new Error("An unknown RPC error occurred."), { cause: Object.assign(new Error("HTTP request failed."), { status: 429 }) });
        expect(logReadRetry(wrapped)?.attempts).toBe(RATE_LIMIT_ATTEMPTS);
    });
    it("reads an error nested under fifteen others and none nested deeper, as contractRefusal does", () => {
        const nestedUnder = (wrappers: number, code: number) => Array.from({ length: wrappers }).reduce<Error>(
            (cause) => Object.assign(new Error("An unknown RPC error occurred."), { cause }),
            Object.assign(new Error("RPC Request failed."), { code }),
        );
        expect(logReadRetry(nestedUnder(15, 4444))?.kind).toBe("pruned-history");
        expect(logReadRetry(nestedUnder(16, 4444))).toBeNull();
        expect(contractRefusal(nestedUnder(15, 3))).toBe("revert");
        expect(contractRefusal(nestedUnder(16, 3))).toBeNull();
    });
    it("names a rate limit by the JSON-RPC code 429 alone", () => {
        expect(logReadRetry(Object.assign(new Error("RPC Request failed."), { code: 429 }))?.attempts).toBe(RATE_LIMIT_ATTEMPTS);
    });
    it.each([
        { code: 3 }, { code: -32000 }, { code: 4900 },
        { status: 400 }, { status: 401 }, { status: 404 }, { status: 500 }, { status: 503 },
    ])("names no retry for %o, whose text says neither", (answer) => {
        expect(logReadRetry(Object.assign(new Error("RPC Request failed."), answer))).toBeNull();
    });
    it("backs a rate limit off further than pruned history, and never past its ceiling", () => {
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        const pruned = logReadRetry(Object.assign(new Error("x"), { code: 4444 }))!;
        const limited = logReadRetry(Object.assign(new Error("x"), { status: 429 }))!;
        expect(limited.delayMs(1)).toBeGreaterThanOrEqual(pruned.delayMs(1));
        for (let a = 1; a < RATE_LIMIT_ATTEMPTS; a++) {
            expect(limited.delayMs(a + 1)).toBeGreaterThan(0);
            expect(limited.delayMs(a)).toBeLessThanOrEqual(8_000);
        }
        vi.restoreAllMocks();
    });
    it("names no retry for a range cap, a revert or a malformed answer", () => {
        expect(logReadRetry(new Error("exceed maximum block range: 50000"))).toBeNull();
        expect(logReadRetry(new Error("error code -32005: Log response size exceeded. Maximum allowed number of requested blocks is 1000"))).toBeNull();
        expect(logReadRetry(new Error("execution reverted"))).toBeNull();
        expect(logReadRetry(null)).toBeNull();
        expect(logReadRetry("boom")).toBeNull();
    });
});

// ── Attestations from both resolution paths ─────────────────────────────────


/** A real `Attestation` log, encoded with the coordinator's ABI (the batch
 *  verifier re-emits under the same topic), under `address`. */
function attested(address: Address, orderN: number, blockNumber: bigint, stage: number, logIndex = 0): Log {
    return {
        ...encodeEvent(ATTESTATION_COORDINATOR_ABI as Abi, address, "Attestation", {
            orderHash: word(orderN), processId: word(orderN), attester: SELLER,
            clauseId: word(0xdd), stage, contentRef: word(0xce + orderN),
        }),
        blockNumber,
        logIndex,
        transactionHash: word(0xa0 + orderN),
    } as unknown as Log;
}

describe("parseAttestationLogs", () => {
    it("decodes every field of an Attestation log", () => {
        const [row] = parseAttestationLogs([attested(COORDINATOR, 1, 7n, 2, 5)]);
        expect(row).toEqual({
            orderHash: word(1),
            processId: word(1),
            attester: SELLER,
            clauseId: word(0xdd),
            stage: 2,
            contentRef: word(0xcf),
            blockNumber: 7,
            logIndex: 5,
            transactionHash: word(0xa1),
        });
    });

    it("skips a log of another event rather than throw", () => {
        expect(parseAttestationLogs([committed(CORE, 1, 3n, 0), attested(COORDINATOR, 2, 4n, 0)]).map((r) => r.orderHash))
            .toEqual([word(2)]);
    });
});

describe("tagAttestationUniverses", () => {
    it("tags each stream with its universe and merges them in block order", () => {
        const rows = tagAttestationUniverses(
            [attested(COORDINATOR, 1, 5n, 0), attested(COORDINATOR, 3, 9n, 0)],
            [attested(VERIFIER, 2, 7n, 0)],
        );
        expect(rows.map((r) => [r.orderHash, r.universe, r.blockNumber])).toEqual([
            [word(1), "direct", 5],
            [word(2), "batch", 7],
            [word(3), "direct", 9],
        ]);
    });

    it("orders two events of one block by their place in it, whichever path emitted them", () => {
        const rows = tagAttestationUniverses(
            [attested(COORDINATOR, 1, 5n, 0, 4), attested(COORDINATOR, 3, 5n, 0, 9)],
            [attested(VERIFIER, 2, 5n, 0, 6)],
        );
        expect(rows.map((r) => [r.orderHash, r.universe])).toEqual([[word(1), "direct"], [word(2), "batch"], [word(3), "direct"]]);
    });
});

describe("fetchAttestationRecords", () => {
    const LOGS = [attested(COORDINATOR, 1, 5n, 0), attested(VERIFIER, 2, 3n, 1), committed(CORE, 9, 4n, 0)];

    it("fetches the coordinator and the batch verifier address-filtered and tags each row by its emitter", async () => {
        const client = logClient({ logs: LOGS });
        const rows = await fetchAttestationRecords(client, { core: CORE, attestationCoordinator: COORDINATOR, batchVerifier: VERIFIER }, 0n, 50n);
        expect(rows.map((r) => [r.orderHash, r.universe])).toEqual([[word(2), "batch"], [word(1), "direct"]]);
        expect(client.getLogs).toHaveBeenCalledWith({ address: COORDINATOR, fromBlock: 0n, toBlock: 50n });
        expect(client.getLogs).toHaveBeenCalledWith({ address: VERIFIER, fromBlock: 0n, toBlock: 50n });
    });

    it("reads the coordinator alone when no batch verifier is configured", async () => {
        const client = logClient({ logs: LOGS });
        const rows = await fetchAttestationRecords(client, { core: CORE, attestationCoordinator: COORDINATOR }, 0n, 50n);
        expect(client.getLogs).toHaveBeenCalledTimes(1);
        expect(rows.map((r) => [r.orderHash, r.universe])).toEqual([[word(1), "direct"]]);
    });

    it("reads nothing when neither emitter is configured", async () => {
        const client = logClient({ logs: LOGS });
        await expect(fetchAttestationRecords(client, { core: CORE }, 0n, 50n)).resolves.toEqual([]);
        expect(client.getLogs).not.toHaveBeenCalled();
    });
});

describe("a fetch of several contracts up to the latest block", () => {
    const EVERY: FigaroAddresses = { core: CORE, attestationCoordinator: COORDINATOR, batchVerifier: VERIFIER, keyRegistry: COORDINATOR, membersRegistry: VERIFIER };

    it.each([
        ["fetchAttestationRecords", (c: PublicClient) => fetchAttestationRecords(c, EVERY)],
        ["fetchDiscoveryEvents", (c: PublicClient) => fetchDiscoveryEvents(c, EVERY)],
        ["fetchCoreEvents", (c: PublicClient) => fetchCoreEvents(c, EVERY)],
    ])("%s reads them all over one range, though a block is mined between its reads", async (_name, fetchAll) => {
        const client = logClient({ logs: [] });
        let head = 50n;
        vi.mocked(client.getBlockNumber).mockImplementation(async () => head++);
        await fetchAll(client);
        expect(vi.mocked(client.getLogs).mock.calls.map(([asked]) => asked?.toBlock)).toEqual([50n, 50n]);
    });
});

// ── The agent's stateful context ────────────────────────────────────────────

describe("FigaroContext — sync folds the chain incrementally", () => {
    const OTHER = "0x00000000000000000000000000000000000000ff" as Address;

    it("syncs from genesis, then only the blocks past the last sync", async () => {
        const logs = [committed(CORE, 1, 3n, 0), committed(CORE, 4, 5n, 0)];
        const client = logClient({ logs });
        const ctx = new FigaroContext(client, { core: CORE });

        const first = await ctx.sync();
        expect(first).toEqual({
            newCommits: 2, newResolutions: 0, newClauses: 0, newMembers: 0, newProcessDesigns: 0, newAgreements: 0, syncedToBlock: 50n,
        });
        expect(client.getLogs).toHaveBeenCalledWith({ address: CORE, fromBlock: 0n, toBlock: 50n });
        expect(ctx.syncedBlock).toBe(50n);
        expect(client.getBlockNumber).toHaveBeenCalledWith({ cacheTime: 0 });

        // No new block: nothing is read and nothing is counted.
        vi.mocked(client.getLogs).mockClear();
        const idle = await ctx.sync();
        expect(idle.newCommits).toBe(0);
        expect(idle.syncedToBlock).toBe(50n);
        expect(client.getLogs).not.toHaveBeenCalled();

        // The head moves: the next read starts one block past the last sync.
        logs.push(resolved(CORE, 1, 60n, 0));
        vi.mocked(client.getBlockNumber).mockResolvedValue(80n);
        const next = await ctx.sync();
        expect(client.getLogs).toHaveBeenCalledWith({ address: CORE, fromBlock: 51n, toBlock: 80n });
        expect(next.newCommits).toBe(0);
        expect(next.newResolutions).toBe(1);
        expect(next.syncedToBlock).toBe(80n);
        expect(ctx.getOrder(word(1))!.state).toBe(OrderState.Resolved);
        expect(ctx.getOrder(word(4))!.state).toBe(OrderState.Active);
    });

    it("finds a wallet's processes as buyer or as seller, and no one else's", async () => {
        const ctx = new FigaroContext(logClient({ logs: [committed(CORE, 1, 3n, 0)] }), { core: CORE });
        await ctx.sync();
        expect(ctx.getMyProcesses(BUYER).map((p) => p.processId)).toEqual([word(1)]);
        expect(ctx.getMyProcesses(upperHex(SELLER)).map((p) => p.processId)).toEqual([word(1)]);
        expect(ctx.getMyProcesses(OTHER)).toEqual([]);
        expect(ctx.getProcessesAsBuyer(BUYER).map((p) => p.processId)).toEqual([word(1)]);
        expect(ctx.getOrdersAsSeller(SELLER).map((o) => o.orderHash)).toEqual([word(1)]);
    });
});

describe("FigaroContext — the edges of each check", () => {
    const KEYS = "0x00000000000000000000000000000000000000e1" as Address;
    const MEMBERS = "0x00000000000000000000000000000000000000e2" as Address;
    const result = (newCommits: number, newResolutions: number) =>
        ({ newCommits, newResolutions, newClauses: 0, newMembers: 0, newProcessDesigns: 0, newAgreements: 0, syncedToBlock: 50n });

    it("reads block 0 when the head is block 0", async () => {
        const client = logClient({ logs: [committed(CORE, 1, 0n, 0)] });
        vi.mocked(client.getBlockNumber).mockResolvedValue(0n);
        const ctx = new FigaroContext(client, { core: CORE });
        expect((await ctx.sync()).newCommits).toBe(1);
        expect(client.getLogs).toHaveBeenCalledWith({ address: CORE, fromBlock: 0n, toBlock: 0n });
    });

    it("reads each configured registry over the same blocks, and hands what it read to the discovery graph", async () => {
        const client = logClient();
        const ctx = new FigaroContext(client, { core: CORE, keyRegistry: KEYS, membersRegistry: MEMBERS });
        const applied = vi.spyOn(ctx.discovery, "applyEvents");
        await ctx.sync();
        expect(client.getLogs).toHaveBeenCalledWith({ address: KEYS, fromBlock: 0n, toBlock: 50n });
        expect(client.getLogs).toHaveBeenCalledWith({ address: MEMBERS, fromBlock: 0n, toBlock: 50n });
        expect(applied).toHaveBeenCalledTimes(1);
        expect(applied.mock.calls[0][0]).toEqual(noDiscoveryEvents());
    });

    it("gives the active processes, and each catalog as the discovery graph holds it", async () => {
        const ctx = new FigaroContext(logClient({ logs: [committed(CORE, 1, 3n, 0)] }), { core: CORE });
        await ctx.sync();
        expect(ctx.getActiveProcesses().map((p) => p.processId)).toEqual([word(1)]);
        const held = { clauses: [{}], members: [{}], designs: [{}], agreements: [{}], binding: {} } as never as Record<string, never>;
        vi.spyOn(ctx.discovery, "getClauses").mockReturnValue(held.clauses);
        vi.spyOn(ctx.discovery, "getMembers").mockReturnValue(held.members);
        vi.spyOn(ctx.discovery, "getProcessDesigns").mockReturnValue(held.designs);
        vi.spyOn(ctx.discovery, "getAgreements").mockReturnValue(held.agreements);
        const binding = vi.spyOn(ctx.discovery, "getAgreementBinding").mockReturnValue(held.binding);
        expect(ctx.getClauses()).toBe(held.clauses);
        expect(ctx.getMembers()).toBe(held.members);
        expect(ctx.getProcessDesigns()).toBe(held.designs);
        expect(ctx.getAgreements()).toBe(held.agreements);
        expect(ctx.getAgreementBinding(word(7))).toBe(held.binding);
        expect(binding).toHaveBeenCalledWith(word(7));
    });

    it("counts a wallet as a party by each order's own buyer and seller, as walletRecord does", async () => {
        const OTHER = "0x00000000000000000000000000000000000000ee" as Address;
        // A later order of process 1 that names OTHER as its buyer. FigaroCore
        // refuses such a commit (`NotProcessBuyer`), so no chain holds one;
        // over events that did, the per-order reading is the one kept.
        const later = orderCommittedLog(
            { address: CORE, blockNumber: 4n, transactionHash: word(0xf2) },
            { orderHash: word(2), processId: word(1), buyer: OTHER, payment: 5n, runningTotal: 15n },
        );
        const ctx = new FigaroContext(logClient({ logs: [committed(CORE, 1, 3n, 0), later] }), { core: CORE });
        await ctx.sync();
        expect(ctx.getProcess(word(1))!.rootBuyer.toLowerCase()).toBe(BUYER.toLowerCase());
        expect(ctx.getMyProcesses(OTHER).map((p) => p.processId)).toEqual([word(1)]);
        expect(ctx.getProcessesAsBuyer(OTHER)).toEqual([]);
        expect(ctx.getMyProcesses(BUYER).map((p) => p.processId)).toEqual([word(1)]);
    });

    it("finds no process for a wallet whose address sorts after the buyer's and the seller's", async () => {
        const ctx = new FigaroContext(logClient({ logs: [committed(CORE, 1, 3n, 0)] }), { core: CORE });
        await ctx.sync();
        expect(ctx.getMyProcesses(`0x${"ff".repeat(20)}` as Address)).toEqual([]);
    });

    describe("watching", () => {
        const watched = () => {
            vi.useFakeTimers();
            const ctx = new FigaroContext(logClient(), { core: CORE });
            const sync = vi.spyOn(ctx, "sync");
            const told: unknown[] = [];
            return { ctx, sync, told, onSync: (r: unknown) => { told.push(r); } };
        };
        afterEach(() => { vi.useRealTimers(); });

        it("syncs once at each interval, however many times watching is started, and stops when told", async () => {
            const { ctx, sync, onSync } = watched();
            sync.mockResolvedValue(result(0, 0));
            ctx.startWatching(1000, onSync);
            ctx.startWatching(1000, onSync);
            await vi.advanceTimersByTimeAsync(999);
            expect(sync).toHaveBeenCalledTimes(0);
            await vi.advanceTimersByTimeAsync(1);
            expect(sync).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1000);
            expect(sync).toHaveBeenCalledTimes(2);
            ctx.stopWatching();
            await vi.advanceTimersByTimeAsync(5000);
            expect(sync).toHaveBeenCalledTimes(2);
            // Stopped, it can be started again; stopping twice is harmless.
            ctx.startWatching(1000, onSync);
            await vi.advanceTimersByTimeAsync(1000);
            expect(sync).toHaveBeenCalledTimes(3);
            ctx.stopWatching();
            ctx.stopWatching();
            await vi.advanceTimersByTimeAsync(5000);
            expect(sync).toHaveBeenCalledTimes(3);
        });

        it("tells the caller of a sync with a new commit or a new resolution, and of no other", async () => {
            const { ctx, sync, told, onSync } = watched();
            sync.mockResolvedValueOnce(result(0, 0)).mockResolvedValueOnce(result(1, 0)).mockResolvedValueOnce(result(0, 1)).mockResolvedValue(result(0, 0));
            ctx.startWatching(1000, onSync);
            await vi.advanceTimersByTimeAsync(1000);
            expect(told).toEqual([]);
            await vi.advanceTimersByTimeAsync(1000);
            expect(told).toEqual([result(1, 0)]);
            await vi.advanceTimersByTimeAsync(1000);
            expect(told).toEqual([result(1, 0), result(0, 1)]);
            await vi.advanceTimersByTimeAsync(1000);
            expect(told).toHaveLength(2);
            ctx.stopWatching();
        });
    });
});
