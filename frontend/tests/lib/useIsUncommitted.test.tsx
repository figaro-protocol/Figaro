/**
 * useIsUncommitted — the predicate behind the pending views. A failed order
 * read leaves nothing known: the predicate answers false, `known` is false,
 * and the read is retried on the content schedule; once a read lands, the
 * payloads whose orders the chain has not seen are uncommitted. Before, one
 * failed read hid every pending order for the rest of the session and the
 * list then claimed the wallet had no orders.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { contentRetryDelayMs } from "@/lib/shared/ipfsService";

const { CLIENT, CORE, VERIFIER, getCoreEventsMock } = vi.hoisted(() => ({
    CLIENT: { chain: { id: 31337 } },
    CORE: "0x00000000000000000000000000000000000000c0" as const,
    VERIFIER: "0x00000000000000000000000000000000000000c9" as const,
    getCoreEventsMock: vi.fn(),
}));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => "0x00000000000000000000000000000000000000a1", client: () => CLIENT }, {
    useWalletClient: () => ({ data: undefined }),
    useWatchContractEvent: () => undefined,
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER }, batchVerifier: () => VERIFIER }));
vi.mock("@/lib/core/indexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/indexer")>()),
    getCoreEvents: (...a: unknown[]) => getCoreEventsMock(...a),
}));
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => ({}) }));

import { computeOrderHash } from "@figaro-protocol/sdk";
import { useIsUncommitted } from "@/lib/checkout/orderPendingSellerSignature";

const PAYLOAD = {
    commitment: {
        processId: `0x${"00".repeat(32)}`,
        buyer: "0x00000000000000000000000000000000000000b1",
        seller: "0x00000000000000000000000000000000000000a1",
        token: "0x00000000000000000000000000000000000000d1",
        payment: 10n,
        runningTotal: 10n,
        checkoutHash: `0x${"c4".repeat(32)}`,
        salt: 1n,
        commitDeadline: 2_000_000_000n,
    },
    agreement: { clauses: [] },
    buyerSig: "0xdeadbeef",
} as unknown as CommitmentPayload;
const EMPTY = { events: { orderCommitted: [], orderResolved: [], processResolved: [] }, committedLogs: [] };
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

describe("useIsUncommitted — a failed read is unknown, retried on the schedule, then known", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        getCoreEventsMock.mockReset();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("answers false with nothing known while the read is in flight and after it failed; the retry lands and the payload reads uncommitted", async () => {
        getCoreEventsMock.mockRejectedValueOnce(new Error("fetch failed: RPC unreachable")).mockResolvedValue(EMPTY);
        const { result } = renderHook(() => useIsUncommitted());
        expect(result.current.known).toBe(false);
        expect(result.current.isUncommitted(PAYLOAD)).toBe(false);

        await flush();
        expect(getCoreEventsMock).toHaveBeenCalledTimes(1);
        expect(result.current.known).toBe(false);
        expect(result.current.isUncommitted(PAYLOAD)).toBe(false);

        await act(async () => { vi.advanceTimersByTime(contentRetryDelayMs(0)); });
        await flush();
        expect(getCoreEventsMock).toHaveBeenCalledTimes(2);
        expect(result.current.known).toBe(true);
        expect(result.current.isUncommitted(PAYLOAD)).toBe(true);
    });

    it("a read that lands first time is known at once", async () => {
        getCoreEventsMock.mockResolvedValue(EMPTY);
        const { result } = renderHook(() => useIsUncommitted());
        await flush();
        expect(getCoreEventsMock).toHaveBeenCalledTimes(1);
        expect(result.current.known).toBe(true);
        expect(result.current.isUncommitted(PAYLOAD)).toBe(true);
    });
});

describe("useIsUncommitted — an order committed on either path is committed", () => {
    beforeEach(() => getCoreEventsMock.mockReset());

    const committedAs = (orderHash: string) => ({
        ...EMPTY,
        events: { ...EMPTY.events, orderCommitted: [{ orderHash }] },
    });

    it("a root order the batch verifier committed, its id derived under the verifier's domain, is not pending", async () => {
        getCoreEventsMock.mockResolvedValue(committedAs(computeOrderHash(PAYLOAD.commitment, 31337, VERIFIER)));
        const { result } = renderHook(() => useIsUncommitted());
        await flush();
        expect(result.current.known).toBe(true);
        expect(result.current.isUncommitted(PAYLOAD)).toBe(false);
    });

    it("a root order FigaroCore committed is not pending", async () => {
        getCoreEventsMock.mockResolvedValue(committedAs(computeOrderHash(PAYLOAD.commitment, 31337, CORE)));
        const { result } = renderHook(() => useIsUncommitted());
        await flush();
        expect(result.current.isUncommitted(PAYLOAD)).toBe(false);
    });
});
