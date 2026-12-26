/**
 * The read hooks that used to turn a failed read into an empty or earlier
 * answer keep the states apart: a wallet's processes are `failed`, never
 * `[]`; a process's resolve capacity and a member's resolution history are
 * shown only for the process or member they were read for, and not at all
 * when their read failed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const { WALLET, CLIENT, reads } = vi.hoisted(() => ({
    WALLET: "0x00000000000000000000000000000000000000b1" as const,
    CLIENT: { chain: { id: 31337 } },
    reads: { coreEvents: vi.fn(), capacity: vi.fn(), history: vi.fn() },
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET, client: () => CLIENT }));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x1111111111111111111111111111111111111111" }));
vi.mock("@/lib/core/indexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/indexer")>()),
    getCoreEvents: (...args: unknown[]) => reads.coreEvents(...args),
}));
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));
vi.mock("@/lib/core/useHistoryDisagreements", () => ({ useHistoryDisagreements: () => 0 }));
vi.mock("@/lib/core/eventCache", () => ({ deploymentBlock: () => 0n }));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readProcessResolveCapacity: (...args: unknown[]) => reads.capacity(...args),
}));
vi.mock("@/lib/registries/memberResolutionHistory", () => ({
    getBuyerOrSellerResolutionHistory: (...args: unknown[]) => reads.history(...args),
}));

import { useWalletProcessIds } from "@/hooks/useWalletProcessIds";
import useProcessResolveCapacity from "@/hooks/useProcessResolveCapacity";
import { useMemberResolutionHistory } from "@/lib/registries/useMemberResolutionHistory";
import { present } from "@/lib/shared/networkRead";
import { noCoreEvents } from "../support/withdrawGateNet";

const NO_EVENTS = noCoreEvents();
const PROCESS_A = `0x${"a1".repeat(32)}` as const;
const PROCESS_B = `0x${"b2".repeat(32)}` as const;

beforeEach(() => {
    for (const read of Object.values(reads)) read.mockReset();
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe("useWalletProcessIds", () => {
    it("a history the chain answered with no order for the wallet is present and empty", async () => {
        reads.coreEvents.mockResolvedValue({ events: NO_EVENTS });
        const { result } = renderHook(() => useWalletProcessIds(WALLET));
        expect(result.current.status).toBe("pending");
        await waitFor(() => expect(result.current).toEqual(present([])));
    });

    it.each([
        ["a display read", {}],
        ["a read for a party's own act", { ownAct: true }],
    ])("%s whose first read fails is failed, never an empty list", async (_name, options) => {
        reads.coreEvents.mockRejectedValue(new Error("endpoint down"));
        const { result } = renderHook(() => useWalletProcessIds(WALLET, options));
        await waitFor(() => expect(result.current.status).toBe("failed"));
    });

    it("another wallet is pending until its own history answers", async () => {
        reads.coreEvents.mockResolvedValue({ events: NO_EVENTS });
        const { result, rerender } = renderHook(({ wallet }: { wallet: string }) => useWalletProcessIds(wallet), { initialProps: { wallet: WALLET as string } });
        await waitFor(() => expect(result.current.status).toBe("present"));
        reads.coreEvents.mockReturnValue(new Promise(() => {}));
        rerender({ wallet: "0x00000000000000000000000000000000000000c2" });
        expect(result.current.status).toBe("pending");
    });
});

describe("useProcessResolveCapacity", () => {
    const capacityOf = (activeOrderCount: number) => ({ activeOrderCount, cap: 100, remaining: 100 - activeOrderCount });

    it("returns the capacity read for the process", async () => {
        reads.capacity.mockResolvedValue(capacityOf(3));
        const { result } = renderHook(() => useProcessResolveCapacity(PROCESS_A));
        expect(result.current).toBeNull();
        await waitFor(() => expect(result.current).toEqual(capacityOf(3)));
    });

    it("is null when the read failed", async () => {
        reads.capacity.mockRejectedValue(new Error("endpoint down"));
        const { result } = renderHook(() => useProcessResolveCapacity(PROCESS_A));
        await waitFor(() => expect(reads.capacity).toHaveBeenCalled());
        await waitFor(() => expect(console.warn).toHaveBeenCalled());
        expect(result.current).toBeNull();
    });

    it("never shows one process's capacity for another: null until the other's is read, and when that read fails", async () => {
        reads.capacity.mockResolvedValueOnce(capacityOf(3)).mockRejectedValueOnce(new Error("endpoint down"));
        const { result, rerender } = renderHook(({ id }: { id: `0x${string}` }) => useProcessResolveCapacity(id), { initialProps: { id: PROCESS_A as `0x${string}` } });
        await waitFor(() => expect(result.current).toEqual(capacityOf(3)));
        rerender({ id: PROCESS_B });
        expect(result.current).toBeNull();
        await waitFor(() => expect(reads.capacity).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(console.warn).toHaveBeenCalled());
        expect(result.current).toBeNull();
    });

    it("asks nothing for no process", () => {
        const { result } = renderHook(() => useProcessResolveCapacity(undefined));
        expect(result.current).toBeNull();
        expect(reads.capacity).not.toHaveBeenCalled();
    });
});

describe("useMemberResolutionHistory", () => {
    const historyOf = (ordersSold: number) => ({ ordersSold });

    it("loads, then returns the member's history", async () => {
        reads.history.mockResolvedValue(historyOf(2));
        const { result } = renderHook(() => useMemberResolutionHistory("0xa1"));
        expect(result.current).toEqual({ resolutionHistory: null, isLoading: true });
        await waitFor(() => expect(result.current).toEqual({ resolutionHistory: historyOf(2), isLoading: false }));
    });

    it("has no history and is not loading when the read failed", async () => {
        reads.history.mockRejectedValue(new Error("endpoint down"));
        const { result } = renderHook(() => useMemberResolutionHistory("0xa1"));
        await waitFor(() => expect(result.current).toEqual({ resolutionHistory: null, isLoading: false }));
    });

    it("never shows one member's history for another", async () => {
        reads.history.mockResolvedValueOnce(historyOf(2)).mockReturnValueOnce(new Promise(() => {}));
        const { result, rerender } = renderHook(({ seller }: { seller: string }) => useMemberResolutionHistory(seller), { initialProps: { seller: "0xa1" } });
        await waitFor(() => expect(result.current.resolutionHistory).toEqual(historyOf(2)));
        rerender({ seller: "0xb2" });
        expect(result.current).toEqual({ resolutionHistory: null, isLoading: true });
    });

    it("asks nothing and is not loading with no member", () => {
        const { result } = renderHook(() => useMemberResolutionHistory(undefined));
        expect(result.current).toEqual({ resolutionHistory: null, isLoading: false });
        expect(reads.history).not.toHaveBeenCalled();
    });
});
