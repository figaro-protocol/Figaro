/**
 * Sealed handoff data is purged when an order resolves on EITHER path:
 * FigaroBatchVerifier emits the Core's own `OrderResolved` for every batched
 * order, so the watcher covers both addresses.
 *
 * Proves: `useHandoffCleanup` reads `OrderResolved` through the order watcher,
 * on the scan service and driven by its heads, at the Core and at the
 * verifier, and schedules the purge for each resolved order once; and on
 * mount it sweeps the key of a ceremony abandoned more than 24 hours ago,
 * from the tab's own session storage, and keeps a fresh one.
 */
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useHandoffCleanup } from "@/lib/data/handoff/useHandoffCleanup";
import { orderResolvedLog, selectorOf, word, type FixtureLog } from "./__fixtures__/coreLogs";
import { getOrCreateOrderEcdhKeypair, getOrderEcdhKeypair } from "@/lib/data/handoff/ecdh";

const { CORE, VERIFIER, WALLET, node } = vi.hoisted(() => ({
    CORE: "0x3333333333333333333333333333333333333333",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    WALLET: "0x1234567890123456789012345678901234567890",
    // The logs the scan service holds, and the head subscriber the watcher left.
    node: { logs: [] as FixtureLog[], onHead: undefined as ((head: bigint) => void) | undefined },
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER }, batchVerifier: () => VERIFIER }));
vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    cachedGetLogs: async (_chainId: number, opts: { address: string; event: unknown }) =>
        node.logs.filter((l) => l.address.toLowerCase() === opts.address.toLowerCase() && l.topics[0] === selectorOf(opts.event)),
    cachedGetReceiptLogs: async () => [],
    watchScanHead: (onHead: (head: bigint) => void) => {
        node.onHead = onHead;
        return () => { node.onHead = undefined; };
    },
}));

const resolvedAt = (address: string, n: number, block: bigint) =>
    orderResolvedLog({ address, blockNumber: block, orderHash: word(0x0d00 + n), processId: word(0xab00 + n) });

describe("useHandoffCleanup on both paths", () => {
    it("purges an order resolved at the Core and one resolved at the batch verifier, each once, as the heads bring them", async () => {
        node.logs.length = 0;
        const handoffPersistence = { purgeHandoffArtifacts: vi.fn(), schedulePurge: vi.fn(), sweepDuePurges: vi.fn() };
        renderHook(() => useHandoffCleanup({ handoffPersistence }));
        await waitFor(() => expect(node.onHead).toBeDefined());

        node.logs.push(resolvedAt(CORE, 1, 11n), resolvedAt(VERIFIER, 2, 12n));
        act(() => node.onHead!(12n));
        await waitFor(() => expect(handoffPersistence.schedulePurge).toHaveBeenCalledTimes(2));
        expect(handoffPersistence.schedulePurge).toHaveBeenCalledWith(WALLET, word(0xab01), word(0x0d01), 0);
        expect(handoffPersistence.schedulePurge).toHaveBeenCalledWith(WALLET, word(0xab02), word(0x0d02), 0);

        // A later head with nothing new purges nothing again.
        act(() => node.onHead!(13n));
        await act(async () => { await Promise.resolve(); });
        expect(handoffPersistence.schedulePurge).toHaveBeenCalledTimes(2);
    });

    it("on mount, sweeps an abandoned ceremony's key older than 24 hours and keeps a fresh one", () => {
        sessionStorage.clear();
        node.logs.length = 0;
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
