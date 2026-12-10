/**
 * coreReadScope — where the order and process events were read: the host of
 * the view's endpoint, the deployment's first block, and the lowest block
 * through which every order emitter's three events were read.
 *
 * Mutations caught: the highest cursor in the place of the lowest, so a block
 * one event was not read through is claimed; a scope where one event was not
 * read; a scope for an endpoint the cache names nothing for.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { CORE, VERIFIER, m } = vi.hoisted(() => ({
    CORE: "0x1111111111111111111111111111111111111111",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    m: {
        host: "page.example" as string | null,
        through: new Map<string, bigint>(),
    },
}));

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    deploymentBlock: () => 7n,
    scanServiceHost: () => m.host,
    scannedThrough: (_chainId: number, _view: unknown, contract: string, eventName: string) => m.through.get(`${contract}:${eventName}`) ?? null,
    cachedGetLogs: vi.fn(),
    cachedGetReceiptLogs: vi.fn(),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER } }));

import { coreReadScope } from "@/lib/core/indexer";

const VIEW = { client: {} } as unknown as Parameters<typeof coreReadScope>[1];
const EVENTS = ["OrderCommitted", "OrderResolved", "ProcessResolved"];

function readThrough(block: (contract: string, event: string) => bigint) {
    for (const c of [CORE, VERIFIER]) for (const e of EVENTS) m.through.set(`${c}:${e}`, block(c, e));
}

describe("coreReadScope", () => {
    beforeEach(() => {
        m.host = "page.example";
        m.through.clear();
    });

    it("states the lowest block through which every emitter's events were read", () => {
        readThrough((c, e) => (c === VERIFIER && e === "OrderResolved" ? 90n : 100n));
        expect(coreReadScope(31337, VIEW)).toEqual({
            chainId: 31337,
            endpoint: "page.example",
            fromBlock: 7n,
            toBlock: 90n,
            contracts: [CORE, VERIFIER],
        });
    });

    it("states no scope when one event was not read through the view", () => {
        readThrough(() => 100n);
        m.through.delete(`${VERIFIER}:ProcessResolved`);
        expect(coreReadScope(31337, VIEW)).toBeNull();
    });

    it("states no scope for an endpoint the cache names nothing for", () => {
        readThrough(() => 100n);
        m.host = null;
        expect(coreReadScope(31337, VIEW)).toBeNull();
    });
});
