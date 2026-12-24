/**
 * useAttestationCoordinatorActions — a signed commitment is read and restored
 * under the page's chain id, the domain it was signed in. The chain a wallet's
 * client reports plays no part: the order is read through the page's scan
 * client, never through the wallet.
 */
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const w = vi.hoisted(() => ({
    address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as `0x${string}`,
    client: undefined as Record<string, unknown> | undefined,
    write: vi.fn(),
}));

vi.mock("wagmi", async () => {
    const { wagmiMock, writeHooks } = await import("../support/wagmiMock");
    return wagmiMock({ address: () => w.address, client: () => w.client, chainId: 11155111 }, writeHooks(() => w.write));
});

// The order's commit and the restore of its commitment, each recording the
// chain id it is called with.
import { filing } from "../support/attestationFiling";
import { caught } from "../support/readStates";
import { useAttestationCoordinatorActions } from "@/lib/core/useAttestationCoordinatorActions";

function attestCaught(): Promise<unknown> {
    const { result } = renderHook(() => useAttestationCoordinatorActions());
    return caught(() => result.current.submitAttestation("buyer", { orderHash: `0x${"0d".repeat(32)}`, clauseId: `0x${"ab".repeat(32)}`, stage: 0 }));
}

describe("useAttestationCoordinatorActions — the chain id is the page's", () => {
    it("a wallet client that reports no chain: the order is read and restored under the page's chain id", async () => {
        w.client = { readContract: vi.fn(), simulateContract: vi.fn() };
        filing.orderReads = [];
        filing.restores = [];
        await attestCaught();
        expect(filing.orderReads).toEqual([11155111]);
        expect(filing.restores).toEqual([11155111]);
    });

    it("a wallet client on another chain: the order is still read and restored under the page's chain id", async () => {
        w.client = { chain: { id: 1 }, readContract: vi.fn(), simulateContract: vi.fn() };
        filing.orderReads = [];
        filing.restores = [];
        await attestCaught();
        expect(filing.orderReads).toEqual([11155111]);
        expect(filing.restores).toEqual([11155111]);
    });
});
