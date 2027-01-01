/**
 * One read path for the Core's order events. Every consumer of the order
 * history — a process's orders, a wallet's processes, the /orders rows and
 * the explorer's graph corpus — reads through `getCoreEvents`, the indexer's
 * one parsed reader over every order emitter. A consumer that paired the
 * low-level readers with its own cast-and-parse is a copy that drifts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/partyContracts";
import "../support/clauseSpecsLoaded";
import "../support/noProcessDesigns";
import { renderHook, waitFor } from "@testing-library/react";
import { OrderState, type CoreEvents, type OrderCommittedEvent } from "@figaro-protocol/sdk";
import { word } from "./__fixtures__/coreLogs";

const { BUYER, SELLER, PROCESS, CLIENT, getCoreEventsMock } = vi.hoisted(() => ({
    CLIENT: { chain: { id: 31337 } },
    BUYER: "0x00000000000000000000000000000000000000b1" as const,
    SELLER: "0x00000000000000000000000000000000000000a1" as const,
    PROCESS: `0x${"51".repeat(32)}` as const,
    getCoreEventsMock: vi.fn(),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => BUYER, client: () => CLIENT }, {
    useWatchContractEvent: () => undefined,
}));
// The one reader answers; the low-level per-event readers refuse, so a
// consumer that bypasses the one reader reads nothing.
vi.mock("@/lib/core/indexer", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/core/indexer")>();
    const refuse = async () => {
        throw new Error("read outside getCoreEvents");
    };
    return {
        ...actual,
        getCoreEvents: (...args: unknown[]) => getCoreEventsMock(...args),
        getAllOrderCommitted: refuse,
        getAllOrderResolved: refuse,
    };
});
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
// The live watcher reads the same cache on each new head
// (`tests/lib/orderEventWatch.test.tsx`); here it has not answered yet.
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));
vi.mock("@/lib/core/attestationIndexer", () => ({ getAllAttestationRecords: async () => [] }));
vi.mock("@/lib/composability/contracts", () => ({
    getWitnessSwapAndCommitCoordinator: () => null,
}));

import { useProcessOrders } from "@/hooks/useProcessOrders";
import { useWalletProcessIds } from "@/hooks/useWalletProcessIds";
import { useWalletProcessRows } from "@/lib/core/walletProcessQueries";
import { useGraphCorpus } from "@/lib/data/graphCorpus";
import { mapRead, present } from "@/lib/shared/networkRead";

const COMMITTED: OrderCommittedEvent = {
    orderHash: word(0x50),
    processId: PROCESS,
    buyer: BUYER,
    seller: SELLER,
    token: "0x00000000000000000000000000000000000000c1",
    payment: 10n,
    runningTotal: 10n,
    checkoutHash: word(0xc4ec),
    salt: 1n,
    commitDeadline: 2_000_000_000n,
    blockNumber: 7,
    transactionHash: word(0x50),
};
const EVENTS: CoreEvents = { orderCommitted: [COMMITTED], orderResolved: [], processResolved: [] };

describe("the order consumers read through getCoreEvents", () => {
    beforeEach(() => {
        getCoreEventsMock.mockReset();
        getCoreEventsMock.mockResolvedValue({ events: EVENTS, committedLogs: [], byPath: [{ path: "direct", events: EVENTS }] });
    });

    it("useProcessOrders", async () => {
        const { result } = renderHook(() => useProcessOrders(PROCESS));
        await waitFor(() => expect(mapRead(result.current, (orders) => orders.map((o) => o.processId))).toEqual(present([PROCESS])));
        expect(getCoreEventsMock).toHaveBeenCalled();
    });

    it("useWalletProcessIds", async () => {
        const { result } = renderHook(() => useWalletProcessIds(BUYER));
        await waitFor(() => expect(mapRead(result.current, (summaries) => summaries.map((s) => s.processId))).toEqual(present([PROCESS])));
        expect(getCoreEventsMock).toHaveBeenCalled();
    });

    it("useWalletProcessRows", async () => {
        const { result } = renderHook(() => useWalletProcessRows("buyer"));
        await waitFor(() => expect(mapRead(result.current.read, (rows) => rows.map((r) => r.processId))).toEqual(present([PROCESS])));
        expect(getCoreEventsMock).toHaveBeenCalled();
    });

    it("a process read as resolved is active in neither wallet reader, though its order's own OrderResolved was not read", async () => {
        const closed: CoreEvents = { ...EVENTS, processResolved: [{ processId: PROCESS, buyer: BUYER, orderCount: 1n, blockNumber: 9 }] };
        getCoreEventsMock.mockResolvedValue({ events: closed, committedLogs: [], byPath: [{ path: "direct", events: closed }] });
        const { result } = renderHook(() => ({ rows: useWalletProcessRows("buyer").read, processes: useWalletProcessIds(BUYER) }));
        await waitFor(() => expect(mapRead(result.current.rows, (rows) => rows.map((r) => r.isResolved))).toEqual(present([true])));
        await waitFor(() => expect(mapRead(result.current.processes, (all) => all.map((p) => [p.hasActive, p.orders.map((o) => o.state)])))
            .toEqual(present([[false, [OrderState.Resolved]]])));
    });

    it("useGraphCorpus", async () => {
        const { result } = renderHook(() => useGraphCorpus());
        await waitFor(() => expect(result.current.status).toBe("present"));
        expect(mapRead(result.current, (corpus) => [...corpus.process.processes.keys()])).toEqual(present([PROCESS]));
        expect(getCoreEventsMock).toHaveBeenCalled();
    });
});
