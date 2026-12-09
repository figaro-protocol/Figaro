/**
 * One view of the history for one reader's call (`openHistoryView`,
 * `historyRead`): every scan and point read of the call goes through the one
 * endpoint chosen when the view opened, so a scan's rows are never joined with
 * an answer from another endpoint. A receipt is read through the view and
 * answers for the block the caller's log names, or for none.
 *
 * Proves: with a list of endpoints, a view opened while the first does not
 * answer holds the second, and every scan made with it reads through the
 * second even once the first answers again; a view opened later holds the
 * first; a receipt whose block differs from the caller's log is refused, and
 * one in the same block is taken. Does not prove: that each reader opens one
 * view per call (read at each reader; `docs/FRONTEND.md`).
 */
import { describe, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/shared/publicClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/publicClient")>()),
    get publicClient() {
        return page.client;
    },
}));

import { cachedGetLogs, cachedGetReceiptLogs, historyRead, openHistoryView, type HistoryView } from "@/lib/core/eventCache";

const event = { type: "event", name: "E", inputs: [] };

function endpoint(url: string) {
    const asked: string[] = [];
    let up = true;
    return {
        asked,
        setUp: (v: boolean) => { up = v; },
        client: {
            transport: { key: "http", url },
            getBlockNumber: async () => {
                if (!up) throw new Error("503");
                return 100n;
            },
            getLogs: async ({ address }: { address: string }) => {
                asked.push(address);
                return [];
            },
        },
    };
}

describe("one view for one reader's call", () => {
    it("holds the endpoint it opened on for every scan of the call", async () => {
        const first = endpoint("https://first-view.example/rpc");
        const second = endpoint("https://second-view.example/rpc");
        page.client = { ...first.client, scanServices: [first.client, second.client] };
        first.setUp(false);
        const read = await historyRead();
        first.setUp(true);
        const a = "0x000000000000000000000000000000000000a001" as const;
        const b = "0x000000000000000000000000000000000000a002" as const;
        await cachedGetLogs(9301, { address: a, event, eventName: "E" }, read);
        await cachedGetLogs(9301, { address: b, event, eventName: "E" }, read);
        expect([...new Set(second.asked)]).toEqual([a, b]);
        expect(first.asked).toEqual([]);
        // A view opened now holds the first, which answers again.
        const later = await openHistoryView();
        expect(later.client).toBe(first.client);
    });
});

describe("a receipt read through the view", () => {
    const hash = `0x${"ab".repeat(32)}` as const;
    const inBlock = (blockHash: `0x${string}`) =>
        ({ client: { getTransactionReceipt: async () => ({ blockHash, logs: [{ logIndex: 0 }] }) } }) as unknown as HistoryView;

    it("is refused when it is in another block than the caller's log", async () => {
        await expect(
            cachedGetReceiptLogs(9302, { transactionHash: hash, blockHash: `0x${"01".repeat(32)}` }, { view: inBlock(`0x${"02".repeat(32)}`) }),
        ).rejects.toThrow(/not in/);
    });

    it("is taken when it is in the caller's log's block", async () => {
        const blockHash = `0x${"03".repeat(32)}` as const;
        await expect(cachedGetReceiptLogs(9303, { transactionHash: hash, blockHash }, { view: inBlock(blockHash) })).resolves.toHaveLength(1);
    });
});
