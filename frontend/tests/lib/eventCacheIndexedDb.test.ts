/**
 * The event cache's store in IndexedDB: what one visit keeps, the next reads.
 *
 * Proves: the scanned logs and their cursor, a receipt, and the mark of a
 * second reading are each written and read back by a later visit, which then
 * asks only for what is new; an entry that does not parse reads as none; an
 * entry a second reading disagrees with is deleted. Does not prove: anything of
 * a real browser's IndexedDB, which a stand-in of the calls used takes the
 * place of here.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "../support/pageClient";

const stored = new Map<string, unknown>();

/** The calls of IndexedDB the cache makes, over `stored`. */
function standInIndexedDb() {
    const later = (run: () => void) => { setTimeout(run, 0); };
    const request = (result: unknown) => {
        const req = { result, onsuccess: null as null | (() => void) };
        later(() => req.onsuccess?.());
        return req;
    };
    const db = {
        objectStoreNames: { contains: () => true },
        transaction: () => {
            const tx = {
                oncomplete: null as null | (() => void),
                objectStore: () => ({
                    get: (key: string) => request(stored.get(key)),
                    put: (value: unknown, key: string) => { stored.set(key, value); },
                    delete: (key: string) => { stored.delete(key); },
                }),
            };
            later(() => tx.oncomplete?.());
            return tx;
        },
    };
    return { open: () => request(db) };
}

beforeAll(() => vi.stubGlobal("indexedDB", standInIndexedDb()));
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => stored.clear());

/** The cache as a new visit loads it: nothing held in memory. */
async function visit() {
    vi.resetModules();
    return import("@/lib/core/eventCache");
}

const event = { type: "event", name: "E", inputs: [] };
const address = `0x${"ab".repeat(20)}` as `0x${string}`;
const transactionHash = `0x${"12".repeat(32)}` as `0x${string}`;
const blockHash = `0x${"34".repeat(32)}` as `0x${string}`;
const CHAIN = 9100;

/** An endpoint holding one log at block 10, its head at block 100, that says
 *  what it was asked. */
function endpoint(url: string, blocks: bigint[] = [10n]) {
    const asked: bigint[] = [];
    const receipts: string[] = [];
    return {
        asked,
        receipts,
        client: {
            transport: { key: "http", url },
            getBlockNumber: async () => 100n,
            getBlock: async () => ({ number: 100n }),
            getChainId: async () => CHAIN,
            getLogs: async ({ fromBlock }: { fromBlock: bigint }) => {
                asked.push(fromBlock);
                return blocks
                    .filter((b) => b >= fromBlock)
                    .map((b) => ({ address, blockNumber: b, transactionHash, logIndex: 0 }));
            },
            getTransactionReceipt: async ({ hash }: { hash: string }) => {
                receipts.push(hash);
                return { blockHash, logs: [{ address, blockNumber: 10n, transactionHash, logIndex: 0 }] };
            },
        },
    };
}

async function read(cache: Awaited<ReturnType<typeof visit>>) {
    return cache.cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await cache.historyRead());
}

const entryKeys = () => [...stored.keys()].filter((k) => !k.includes(":second:"));

describe("the event cache in IndexedDB", () => {
    it("keeps the scanned logs and the cursor, and a later visit asks only for the blocks after it", async () => {
        const first = endpoint("https://logs.example/rpc");
        page.client = first.client;
        await read(await visit());
        await vi.waitFor(() => expect(entryKeys()).toHaveLength(1));

        const second = endpoint("https://logs.example/rpc", []);
        page.client = second.client;
        const rows = await read(await visit());
        expect(rows.map((l) => l.blockNumber)).toEqual([10n]);
        expect(second.asked.every((from) => from > 100n)).toBe(true);
    });

    it("reads an entry that does not parse as none, and scans again", async () => {
        const first = endpoint("https://logs.example/rpc");
        page.client = first.client;
        await read(await visit());
        await vi.waitFor(() => expect(entryKeys()).toHaveLength(1));
        stored.set(entryKeys()[0], { logs: "not json", cursor: "100" });

        const second = endpoint("https://logs.example/rpc");
        page.client = second.client;
        expect((await read(await visit())).map((l) => l.blockNumber)).toEqual([10n]);
        expect(second.asked[0]).toBe(first.asked[0]);
    });

    it("keeps a receipt for a later visit, and reads one that does not parse again", async () => {
        const first = endpoint("https://receipts.example/rpc");
        page.client = first.client;
        const receipt = async () => {
            const cache = await visit();
            return cache.cachedGetReceiptLogs(CHAIN, { transactionHash, blockHash }, await cache.historyRead());
        };
        await receipt();
        await vi.waitFor(() => expect(stored.size).toBe(1));
        expect((await receipt()).map((l) => l.blockNumber)).toEqual([10n]);
        expect(first.receipts).toHaveLength(1);

        stored.set([...stored.keys()][0], { logs: "not json", blockHash });
        await receipt();
        expect(first.receipts).toHaveLength(2);
    });

    it("keeps how far a second reading agreed, and deletes the entry one disagrees with", async () => {
        const own = endpoint("https://compared.example/rpc");
        const wallet = endpoint("https://wallet.example/rpc");
        page.client = own.client;
        const compared = async (other: ReturnType<typeof endpoint>) => {
            const cache = await visit();
            cache.setSecondHistoryReader({ id: "wallet", client: other.client as never });
            return read(cache);
        };
        await compared(wallet);
        await vi.waitFor(() => expect(stored.size).toBe(2));

        const again = endpoint("https://wallet.example/rpc");
        await compared(again);
        expect(again.asked).toEqual([]);

        // Without the mark the whole range is compared again, and found apart.
        stored.delete([...stored.keys()].find((k) => k.includes(":second:"))!);
        await expect(compared(endpoint("https://wallet.example/rpc", [10n, 20n]))).rejects.toThrow();
        await vi.waitFor(() => expect(entryKeys()).toHaveLength(0));
    });
});
