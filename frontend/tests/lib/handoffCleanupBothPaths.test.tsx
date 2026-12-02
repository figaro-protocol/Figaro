/**
 * Sealed handoff data is purged when an order resolves on EITHER path:
 * FigaroBatchVerifier emits the Core's own `OrderResolved` for every batched
 * order, so the watcher must cover both addresses.
 *
 * Proves: `useHandoffCleanup` watches `OrderResolved` at the Core and at the
 * verifier, and schedules the purge for a resolved order it is handed; and on
 * mount it sweeps the key of a ceremony abandoned more than 24 hours ago, from
 * the tab's own session storage, and keeps a fresh one.
 */
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useHandoffCleanup } from "@/lib/data/handoff/useHandoffCleanup";
import { word } from "./__fixtures__/coreLogs";
import { getOrCreateOrderEcdhKeypair, getOrderEcdhKeypair } from "@/lib/data/handoff/ecdh";

const { CORE, VERIFIER, WALLET, watchMock } = vi.hoisted(() => ({
    CORE: "0x3333333333333333333333333333333333333333",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    WALLET: "0x1234567890123456789012345678901234567890",
    watchMock: vi.fn(),
}));
const publicClient = { getBlockNumber: async () => 100n, watchContractEvent: (...a: unknown[]) => watchMock(...a) };

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET, client: () => publicClient }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER }, batchVerifier: () => VERIFIER }));

describe("useHandoffCleanup on both paths", () => {
    it("watches OrderResolved at the Core and at the batch verifier, and purges a resolved order", async () => {
        watchMock.mockReset().mockReturnValue(() => undefined);
        const handoffPersistence = { purgeHandoffArtifacts: vi.fn(), schedulePurge: vi.fn(), sweepDuePurges: vi.fn() };
        renderHook(() => useHandoffCleanup({ handoffPersistence }));
        await waitFor(() => expect(watchMock).toHaveBeenCalledTimes(1));
        const [{ address, eventName, onLogs }] = watchMock.mock.calls[0] as [{ address: string[]; eventName: string; onLogs: (l: unknown[]) => void }];
        expect(eventName).toBe("OrderResolved");
        expect([address].flat().map((a) => a.toLowerCase()).sort()).toEqual([CORE, VERIFIER].sort());
        act(() => onLogs([{ args: { orderHash: word(0x0d), processId: word(0xab) } }]));
        expect(handoffPersistence.schedulePurge).toHaveBeenCalledWith(WALLET, word(0xab), word(0x0d), 0);
    });

    it("on mount, sweeps an abandoned ceremony's key older than 24 hours and keeps a fresh one", () => {
        sessionStorage.clear();
        watchMock.mockReset().mockReturnValue(() => undefined);
        getOrCreateOrderEcdhKeypair(WALLET, "order-fresh");
        // A key stamped 25 hours ago, in the store the hook's sweep reads.
        const store = JSON.parse(sessionStorage.getItem("figaro-ecdh-keys") ?? "{}");
        store[`${WALLET.toLowerCase()}:order-abandoned`] = { publicKeyHex: "0xpub", privateKeyHex: "0xpriv", createdAt: Date.now() - 25 * 60 * 60 * 1000 };
        sessionStorage.setItem("figaro-ecdh-keys", JSON.stringify(store));
        expect(getOrderEcdhKeypair(WALLET, "order-abandoned")).not.toBeNull();

        const handoffPersistence = { purgeHandoffArtifacts: vi.fn(), schedulePurge: vi.fn(), sweepDuePurges: vi.fn() };
        renderHook(() => useHandoffCleanup({ handoffPersistence }));

        expect(getOrderEcdhKeypair(WALLET, "order-abandoned")).toBeNull();
        expect(getOrderEcdhKeypair(WALLET, "order-fresh")).not.toBeNull();
        expect(handoffPersistence.sweepDuePurges).toHaveBeenCalledWith(WALLET);
    });
});
