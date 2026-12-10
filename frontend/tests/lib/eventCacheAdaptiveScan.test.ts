import { describe, it, expect, vi } from "vitest";

/** The page's scan client: the event cache takes no client from a caller and
 *  reads through the page's own, so a test sets it here before each read. */
const page = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/shared/publicClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/publicClient")>()),
    get publicClient() {
        return page.client;
    },
}));

import { cachedGetLogs, historyRead, getLogsAdaptive, scanService, scanServiceHost, scannedThrough } from "@/lib/core/eventCache";

/** A provider that refuses any range wider than `cap` blocks the way public
 *  gateways do, and otherwise returns one synthetic log per block that
 *  carries a log (so coverage — nothing skipped, nothing doubled — is
 *  checkable from the result). */
function cappingProvider(cap: bigint, latest: bigint, logBlocks: bigint[], message: string) {
    const calls: Array<[bigint, bigint]> = [];
    return {
        calls,
        getBlockNumber: async () => latest,
        getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint; address: `0x${string}`; event: unknown }) => {
            calls.push([fromBlock, toBlock]);
            if (toBlock - fromBlock + 1n > cap) throw new Error(message);
            return logBlocks
                .filter((b) => b >= fromBlock && b <= toBlock)
                .map((b) => ({ address: ADDRESS, blockNumber: b, transactionHash: `0x${b.toString(16)}`, logIndex: 0 }));
        },
    };
}

const ADDRESS = "0x992f81049444A5275b4F92e69805a2F8c88B6386" as const;

describe("getLogsAdaptive", () => {
    it("reads the whole range in ONE call when the provider allows it", async () => {
        const p = cappingProvider(1_000_000n, 11_500_000n, [11_488_800n, 11_499_999n], "unused");
        const logs = await getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: 11_488_797n });
        expect(p.calls).toEqual([[11_488_797n, 11_500_000n]]);
        expect(logs.map((l) => l.blockNumber)).toEqual([11_488_800n, 11_499_999n]);
    });

    it("halves the window on a range-cap error and covers every block exactly once", async () => {
        // thirdweb's wording, 1 000-block cap, ~20k-block range: the scan
        // must shrink to ≤ 1 000 and walk the range without gaps or overlap.
        const latest = 11_508_790n;
        const from = 11_488_797n;
        const logBlocks = [from, from + 999n, from + 1_000n, 11_500_123n, latest];
        const p = cappingProvider(1_000n, latest, logBlocks,
            "error code -32005: Log response size exceeded. Maximum allowed number of requested blocks is 1000");
        const logs = await getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: from });
        expect(logs.map((l) => l.blockNumber)).toEqual(logBlocks);
        // Successful calls tile [from, latest] contiguously.
        const ok = p.calls.filter(([a, b], i) => b - a + 1n <= 1_000n && !(i > 0 && p.calls[i - 1][0] === a && p.calls[i - 1][1] === b));
        expect(ok[0][0]).toBe(from);
        expect(ok[ok.length - 1][1]).toBe(latest);
        for (let i = 1; i < ok.length; i++) expect(ok[i][0]).toBe(ok[i - 1][1] + 1n);
    });

    // 1rpc's keyless gateway caps eth_getLogs at 50 blocks. The scan reads
    // every range from it, whatever words the refusal uses: the window halves
    // on any refusal the SDK's retry rule does not claim, down to one block.
    it.each([
        "eth_getLogs is limited to 0 - 50 blocks range",
        "invalid params", // a gateway whose refusal names no range at all
    ])("reads every block from a provider capped at 50 blocks (%s)", async (message) => {
        const latest = 12_000_123n;
        const from = 11_998_000n; // ~2 100 blocks: forty-odd 50-block reads
        const logBlocks = [from, from + 49n, from + 50n, 11_999_999n, latest];
        const p = cappingProvider(50n, latest, logBlocks, message);
        const logs = await getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: from });
        expect(logs.map((l) => l.blockNumber)).toEqual(logBlocks);
        const ok = p.calls.filter(([a, b], i) => b - a + 1n <= 50n && !(i > 0 && p.calls[i - 1][0] === a && p.calls[i - 1][1] === b));
        expect(ok[0][0]).toBe(from);
        expect(ok[ok.length - 1][1]).toBe(latest);
        for (let i = 1; i < ok.length; i++) expect(ok[i][0]).toBe(ok[i - 1][1] + 1n);
    });

    it("propagates an error that persists down to a one-block range, unchanged", async () => {
        const calls: Array<[bigint, bigint]> = [];
        const p = {
            getBlockNumber: async () => 100n,
            getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }): Promise<unknown[]> => {
                calls.push([fromBlock, toBlock]);
                throw new Error("execution reverted");
            },
        };
        await expect(getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: 0n })).rejects.toThrow(/execution reverted/);
        // The last ask is one block wide: nothing narrower could have answered.
        const [a, b] = calls[calls.length - 1];
        expect(b - a + 1n).toBe(1n);
    });

    // The keyless node under three concurrent readers (probe usp-r7): viem's
    // HttpRequestError with status 429 and the node's "Rate limit exceeded".
    const rateLimited = () => Object.assign(new Error("HTTP request failed.\n\nStatus: 429\nDetails: Rate limit exceeded"), {
        name: "HttpRequestError", status: 429, details: "Rate limit exceeded", shortMessage: "HTTP request failed.",
    });

    it("backs off and asks the same range again on a rate-limit answer", async () => {
        let failures = 2;
        const calls: Array<[bigint, bigint]> = [];
        const p = {
            getBlockNumber: async () => 12_013_795n,
            getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
                calls.push([fromBlock, toBlock]);
                if (failures-- > 0) throw rateLimited();
                return [{ blockNumber: 11_922_700n, transactionHash: "0x01", logIndex: 0, address: ADDRESS }];
            },
        };
        const logs = await getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: 11_922_698n }, { retryDelayMs: () => 0 });
        expect(logs.map((l) => l.blockNumber)).toEqual([11_922_700n]);
        expect(calls).toEqual(Array(3).fill([11_922_698n, 12_013_795n]));
    });

    it("propagates the RPC's own rate-limit error once every ask is spent", async () => {
        let calls = 0;
        const p = {
            getBlockNumber: async () => 100n,
            getLogs: async (): Promise<unknown[]> => { calls++; throw rateLimited(); },
        };
        await expect(getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: 0n }, { retryDelayMs: () => 0 }))
            .rejects.toMatchObject({ status: 429 });
        expect(calls).toBeGreaterThan(1);
    });

    // publicnode's keyless Sepolia endpoint, as the live site meets it: the
    // same eth_getLogs answers code 4444 "pruned history unavailable" from a
    // pruned backend and the logs from the next one. The error is viem's
    // RpcRequestError shape — `code` and `details` carry the RPC's answer.
    const prunedHistory = () => Object.assign(new Error("RPC Request failed.\n\nDetails: pruned history unavailable"), {
        name: "RpcRequestError", code: 4444, details: "pruned history unavailable", shortMessage: "RPC Request failed.",
    });

    it("asks the same range again on a pruned-history answer and returns its logs", async () => {
        let failures = 3;
        const calls: Array<[bigint, bigint]> = [];
        const p = {
            getBlockNumber: async () => 12_013_795n,
            getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
                calls.push([fromBlock, toBlock]);
                if (failures-- > 0) throw prunedHistory();
                return [{ blockNumber: 11_922_700n, transactionHash: "0x01", logIndex: 0, address: ADDRESS }];
            },
        };
        const logs = await getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: 11_922_698n }, { retryDelayMs: () => 0 });
        expect(logs.map((l) => l.blockNumber)).toEqual([11_922_700n]);
        expect(calls).toEqual(Array(4).fill([11_922_698n, 12_013_795n]));
    });

    it("propagates the RPC's own pruned-history error once every ask is spent", async () => {
        let calls = 0;
        const p = {
            getBlockNumber: async () => 100n,
            getLogs: async (): Promise<unknown[]> => { calls++; throw prunedHistory(); },
        };
        await expect(getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: 0n }, { retryDelayMs: () => 0 }))
            .rejects.toMatchObject({ code: 4444, details: "pruned history unavailable" });
        expect(calls).toBeGreaterThan(1);
    });

    it("keeps a rate limit's budget and pause apart from a run of pruned-history answers before it", async () => {
        const answers: Array<() => unknown> = [...Array(10).fill(prunedHistory), rateLimited];
        let calls = 0;
        const p = {
            getBlockNumber: async () => 100n,
            getLogs: async (): Promise<unknown[]> => {
                calls++;
                const next = answers.shift();
                if (next) throw next();
                return [{ blockNumber: 50n, transactionHash: "0x01", logIndex: 0, address: ADDRESS }];
            },
        };
        const pauses: number[] = [];
        const logs = await getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: 0n }, {
            retryDelayMs: (attempt) => { pauses.push(attempt); return 0; },
        });
        expect(logs.map((l) => l.blockNumber)).toEqual([50n]);
        expect(calls).toBe(12);
        // The 429 is that kind's first ask, so its pause starts at attempt 1.
        expect(pauses).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1]);
    });

    // The query names one contract. A node that answers with a log of another
    // contract is refused at once through the SDK's reader, never decoded as
    // the asked contract's event and never read as a range cap.
    it("refuses a log from another address, in one ask", async () => {
        const calls: Array<[bigint, bigint]> = [];
        const p = {
            getBlockNumber: async () => 100n,
            getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
                calls.push([fromBlock, toBlock]);
                return [
                    { address: ADDRESS, blockNumber: 10n, transactionHash: "0x01", logIndex: 0 },
                    { address: "0x000000000000000000000000000000000000dEaD", blockNumber: 11n, transactionHash: "0x02", logIndex: 0 },
                ];
            },
        };
        await expect(getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: 0n }))
            .rejects.toThrow(/answered a log query for 0x992f81049444A5275b4F92e69805a2F8c88B6386 with a log from 0x000000000000000000000000000000000000dEaD/);
        expect(calls).toEqual([[0n, 100n]]);
    });

    it("returns nothing when the cursor is already past latest", async () => {
        const p = cappingProvider(10n, 5n, [1n], "unused");
        expect(await getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: 6n })).toEqual([]);
        expect(p.calls).toEqual([]);
    });

    it("asks a range again when the node answers it empty, and finds the event in it", async () => {
        let asks = 0;
        const p = {
            getBlockNumber: async () => 100n,
            getLogs: async (): Promise<unknown[]> => {
                asks++;
                return asks === 1 ? [] : [{ address: ADDRESS, blockNumber: 50n, transactionHash: "0x01", logIndex: 0 }];
            },
        };
        const logs = await getLogsAdaptive(p, { address: ADDRESS, event: undefined, fromBlock: 0n });
        expect(logs.map((l) => l.blockNumber)).toEqual([50n]);
        expect(asks).toBe(2);
    });
});

describe("cachedGetLogs cursor", () => {
    it("stores the block the scan covered, so a block landing during the scan is read by the next", async () => {
        const address = "0x00000000000000000000000000000000000c0de1" as const;
        const event = { type: "event", name: "E", inputs: [] };
        let reads = 0;
        const log = { address, blockNumber: 101n, transactionHash: "0x65", logIndex: 0 };
        const client = {
            transport: { key: "http", url: "https://rpc.example/cursor" },
            // The first scan reads 100; block 101 lands during it, so a later read answers 102.
            getBlockNumber: async () => (reads++ < 1 ? 100n : 102n),
            getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
                return 101n >= fromBlock && 101n <= toBlock ? [log] : [];
            },
        };
        page.client = client;
        const first = await cachedGetLogs(9001, { address, event, eventName: "E" }, await historyRead());
        expect(first).toEqual([]);
        const second = await cachedGetLogs(9001, { address, event, eventName: "E" }, await historyRead());
        expect(second.map((l) => l.blockNumber)).toEqual([101n]);
    });
});

describe("cachedGetLogs keeps one cursor per endpoint", () => {
    const address = "0x00000000000000000000000000000000000c0de2" as const;
    const event = { type: "event", name: "E", inputs: [] };
    /** The chain's latest block, moved by each test. */
    let head = 100n;
    /** A client of one endpoint, keeping the first block of each range it is asked
     *  (a range answered empty is asked twice, `EMPTY_RANGE_ASKS`). */
    function endpoint(url: string, key = "http") {
        const asked: bigint[] = [];
        return {
            froms: () => [...new Set(asked)],
            client: {
                transport: { key, url },
                getBlockNumber: async () => head,
                getLogs: async ({ fromBlock }: { fromBlock: bigint; toBlock: bigint }) => {
                    asked.push(fromBlock);
                    return [];
                },
            },
        };
    }

    it("two services with one filter keep two cursors: the second scans from the first block", async () => {
        head = 100n;
        const a = endpoint("https://a.example/v2/SECRET-KEY-A");
        const b = endpoint("https://b.example/rpc");
        page.client = a.client;
        await cachedGetLogs(9002, { address, event, eventName: "E" }, await historyRead());
        expect(a.froms()).toEqual([0n]);
        // The same chain, contract and event through another endpoint does not resume from A's cursor.
        page.client = b.client;
        await cachedGetLogs(9002, { address, event, eventName: "E" }, await historyRead());
        expect(b.froms()).toEqual([0n]);
        // Ten blocks later each endpoint resumes from its own cursor.
        head = 110n;
        page.client = a.client;
        await cachedGetLogs(9002, { address, event, eventName: "E" }, await historyRead());
        page.client = b.client;
        await cachedGetLogs(9002, { address, event, eventName: "E" }, await historyRead());
        expect(a.froms()).toEqual([0n, 101n]);
        expect(b.froms()).toEqual([0n, 101n]);
    });

    /** The page's client when the site names a list: point reads in order,
     *  and the client of each endpoint for the scans (`scanServices`). */
    const listed = (...clients: Array<ReturnType<typeof endpoint>["client"]>) => ({ ...clients[0], scanServices: clients });

    it("with a list, scans wholly through the second endpoint when the first does not answer at the start, under the second's key", async () => {
        head = 100n;
        const down = endpoint("https://down.example/rpc");
        down.client.getBlockNumber = async () => {
            throw new Error("503");
        };
        const up = endpoint("https://up.example/rpc");
        page.client = listed(down.client, up.client);
        await cachedGetLogs(9004, { address, event, eventName: "E" }, await historyRead());
        expect(down.froms()).toEqual([]);
        expect(up.froms()).toEqual([0n]);
        // The second endpoint's cursor is its own: read alone, it resumes from it.
        head = 110n;
        page.client = up.client;
        await cachedGetLogs(9004, { address, event, eventName: "E" }, await historyRead());
        expect(up.froms()).toEqual([0n, 101n]);
    });

    it("with a list, stays on the first endpoint that answers: a range it answers empty is an answer, and the next is never asked", async () => {
        head = 100n;
        const first = endpoint("https://first.example/rpc");
        const second = endpoint("https://second.example/rpc");
        page.client = listed(first.client, second.client);
        await expect(cachedGetLogs(9005, { address, event, eventName: "E" }, await historyRead())).resolves.toEqual([]);
        expect(first.froms()).toEqual([0n]);
        expect(second.froms()).toEqual([]);
    });

    it("with a list, never moves a scan part way: a scan whose endpoint fails fails, and the next is never asked", async () => {
        head = 100n;
        const first = endpoint("https://first-fails.example/rpc");
        first.client.getLogs = async () => {
            throw new Error("internal error");
        };
        const second = endpoint("https://second-unused.example/rpc");
        page.client = listed(first.client, second.client);
        await expect(cachedGetLogs(9006, { address, event, eventName: "E" }, await historyRead())).rejects.toThrow();
        expect(second.froms()).toEqual([]);
    });

    it("names a service by a hash of its address, never the address itself", () => {
        const service = scanService(endpoint("https://a.example/v2/SECRET-KEY-A").client);
        expect(service).toMatch(/^0x[0-9a-f]{32}$/);
        expect(service).not.toContain("SECRET");
        expect(service).not.toBe(scanService(endpoint("https://a.example/v2/SECRET-KEY-B").client));
    });

    it("names a service's host for a page, never its path or query", () => {
        expect(scanServiceHost(endpoint("https://a.example/v2/SECRET-KEY-A?key=K").client)).toBe("a.example");
        expect(scanServiceHost(endpoint("https://site.example/rpc", "connector-first").client)).toBeNull();
    });

    it("says through which block an event was read through one endpoint, and nothing for another", async () => {
        head = 120n;
        const a = endpoint("https://through.example/rpc");
        page.client = a.client;
        const read = await historyRead();
        expect(scannedThrough(9007, read.view, address, "E")).toBeNull();
        await cachedGetLogs(9007, { address, event, eventName: "E" }, read);
        expect(scannedThrough(9007, read.view, address, "E")).toBe(120n);
        expect(scannedThrough(9007, read.view, address, "Other")).toBeNull();
        page.client = endpoint("https://elsewhere.example/rpc").client;
        expect(scannedThrough(9007, (await historyRead()).view, address, "E")).toBeNull();
    });

    it("keeps nothing for a client whose endpoint it cannot name: every read scans from the first block", async () => {
        head = 100n;
        const walletFirst = endpoint("https://site.example/rpc", "connector-first");
        expect(scanService(walletFirst.client)).toBeNull();
        expect(scanService({ getBlockNumber: async () => 1n })).toBeNull();
        page.client = walletFirst.client;
        await cachedGetLogs(9003, { address, event, eventName: "E" }, await historyRead());
        head = 110n;
        page.client = walletFirst.client;
        await cachedGetLogs(9003, { address, event, eventName: "E" }, await historyRead());
        // Both reads started at the first block: no cursor was kept.
        expect(walletFirst.froms()).toEqual([0n]);
    });
});
