import { describe, it, expect, vi, beforeEach } from "vitest";

// The shared event cache is the one store every page reads; a timeline read
// through an RPC the link chose must never write into it (frontend invariant
// S-3: a displayed view cannot be forged through a link).
const cached = vi.hoisted(() => vi.fn(async () => []));
/** The page's scan client, set by the test that reads through it. */
const site = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/core/eventCache", async (importOriginal) => {
    const real = await importOriginal<typeof import("@/lib/core/eventCache")>();
    return { ...real, ...(await import("../support/historyViewMock")).historyViewMock(() => site.client), cachedGetContractEvents: cached, scanClient: () => site.client };
});
// The site's own coordinator: configured here so a read of ANOTHER core can be
// shown never to scan it — the Core holds no pointer to its coordinator, so on
// another deployment only the link can name one.
const SITE_COORD = "0x1111111111111111111111111111111111111111" as const;
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { coordinator: () => SITE_COORD }));

import { buildProcessTimeline } from "@/lib/data/audit/processTimeline";

const PROCESS = `0x${"ab".repeat(32)}` as const;
const CORE = "0x992f81049444A5275b4F92e69805a2F8c88B6386";
const LINK_COORD = "0x2222222222222222222222222222222222222222" as const;

function outsideRpc() {
    const getLogs = vi.fn(async () => []);
    return {
        getLogs,
        client: {
            getChainId: async () => 11155111,
            getBlockNumber: async () => 100n,
            getLogs,
            getBlock: async () => ({ timestamp: 1n }),
        },
    };
}

describe("buildProcessTimeline through an outside RPC", () => {
    beforeEach(() => cached.mockClear());

    it("reads the chain directly and leaves the shared event cache untouched", async () => {
        const { client, getLogs } = outsideRpc();
        const tl = await buildProcessTimeline(PROCESS, CORE, { outside: client as never });
        expect(cached).not.toHaveBeenCalled();
        expect(getLogs).toHaveBeenCalled();
        expect(tl.chainId).toBe(11155111);
    });

    it("reads through the shared cache, on the page's scan client, when the link names no endpoint", async () => {
        const { client, getLogs } = outsideRpc();
        site.client = client;
        await buildProcessTimeline(PROCESS, CORE);
        expect(cached).toHaveBeenCalled();
        expect(getLogs).not.toHaveBeenCalled();
    });
});

describe("buildProcessTimeline on a core other than the page's deployment's — the link names the coordinator and the first block", () => {
    const scanned = (getLogs: ReturnType<typeof vi.fn>) =>
        (getLogs.mock.calls as unknown as [{ address: string; fromBlock: bigint }][]).map(([p]) => p);

    it("never scans the site's coordinator for another core; with none named, reads FigaroCore alone from genesis", async () => {
        const { client, getLogs } = outsideRpc();
        const tl = await buildProcessTimeline(PROCESS, CORE, { outside: client as never });
        const calls = scanned(getLogs);
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.every((c) => c.address.toLowerCase() === CORE.toLowerCase())).toBe(true);
        expect(calls.some((c) => c.address.toLowerCase() === SITE_COORD.toLowerCase())).toBe(false);
        expect(calls.every((c) => c.fromBlock === 0n)).toBe(true);
        expect(tl.coordinatorAddress).toBeNull();
        expect(tl.scannedFromBlock).toBe(0n);
    });

    it("scans the coordinator the link names, from the block the link names, and says so", async () => {
        const { client, getLogs } = outsideRpc();
        const tl = await buildProcessTimeline(PROCESS, CORE, {
            outside: client as never, coordinatorAddress: LINK_COORD, fromBlock: 7n,
        });
        const calls = scanned(getLogs);
        expect(calls.some((c) => c.address.toLowerCase() === LINK_COORD.toLowerCase())).toBe(true);
        expect(calls.some((c) => c.address.toLowerCase() === SITE_COORD.toLowerCase())).toBe(false);
        expect(calls.every((c) => c.fromBlock === 7n)).toBe(true);
        expect(tl.coordinatorAddress).toBe(LINK_COORD);
        expect(tl.scannedFromBlock).toBe(7n);
    });
});
