/**
 * The connected wallet's own service as the event cache's second reading.
 *
 * Proves: a connected wallet whose provider answers for the page's chain is
 * set as the second reader, named by its connector; a wallet on another
 * chain, and no wallet, set none; a visitor who entered its own endpoint gets
 * none, so no log range goes to the wallet's service; the reader is dropped
 * when the hook's page goes. Does not prove: what the wallet's service
 * returns (`eventCacheAgreement.test.ts` compares the two).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const m = vi.hoisted(() => ({
    account: { connector: undefined as unknown, status: "disconnected", chainId: undefined as number | undefined },
    set: [] as unknown[],
    override: undefined as string | undefined,
    asked: 0,
}));

vi.mock("wagmi", () => ({ useAccount: () => m.account }));
vi.mock("@/lib/core/eventCache", () => ({
    setSecondHistoryReader: (r: unknown) => {
        m.set.push(r);
    },
}));
vi.mock("@/lib/shared/publicClient", () => ({
    get userRpcOverride() {
        return m.override;
    },
}));

import { useSecondHistoryReading } from "@/lib/core/useSecondHistoryReading";
import { activeChain } from "@/lib/shared/chains";
import { flushReads } from "../support/readStates";

/** A wallet connector whose provider answers `eth_chainId` with `chainId`. */
const connector = (chainId: number) => ({
    id: "io.wallet.example",
    getProvider: async () => ({
        request: async ({ method }: { method: string }) => {
            m.asked += 1;
            if (method === "eth_chainId") return `0x${chainId.toString(16)}`;
            throw new Error(`not served: ${method}`);
        },
    }),
});

beforeEach(() => {
    m.set = [];
    m.override = undefined;
    m.asked = 0;
    m.account = { connector: undefined, status: "disconnected", chainId: undefined };
});

describe("useSecondHistoryReading", () => {
    it("sets the connected wallet's service as the second reader when it serves the page's chain", async () => {
        m.account = { connector: connector(activeChain.id), status: "connected", chainId: activeChain.id };
        renderHook(() => useSecondHistoryReading());
        await waitFor(() => expect(m.set.at(-1)).not.toBeUndefined());
        const reader = m.set.at(-1) as { id: string; client: unknown } | null;
        expect(reader?.id).toBe(`io.wallet.example:${activeChain.id}`);
        expect(reader?.client).toBeTruthy();
    });

    it("sets none for a wallet on another chain", async () => {
        m.account = { connector: connector(activeChain.id + 1), status: "connected", chainId: activeChain.id + 1 };
        renderHook(() => useSecondHistoryReading());
        await waitFor(() => expect(m.set.length).toBeGreaterThan(0));
        await flushReads(20);
        expect(m.set.every((r) => r === null)).toBe(true);
    });

    it("sets none, and asks the wallet's service nothing, when the visitor entered its own endpoint", async () => {
        m.override = "https://own.example/rpc";
        m.account = { connector: connector(activeChain.id), status: "connected", chainId: activeChain.id };
        renderHook(() => useSecondHistoryReading());
        await flushReads(20);
        expect(m.set).toEqual([null]);
        expect(m.asked).toBe(0);
    });

    it("drops the second reader when the page that set it goes", async () => {
        m.account = { connector: connector(activeChain.id), status: "connected", chainId: activeChain.id };
        const { unmount } = renderHook(() => useSecondHistoryReading());
        await waitFor(() => expect(m.set.at(-1)).not.toBeUndefined());
        unmount();
        expect(m.set.at(-1)).toBeNull();
    });

    it("sets none with no wallet connected", () => {
        renderHook(() => useSecondHistoryReading());
        expect(m.set).toEqual([null]);
    });
});
