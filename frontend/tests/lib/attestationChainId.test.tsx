/**
 * useAttestationCoordinatorActions — a signed commitment is read and restored
 * under the page's chain id, the domain it was signed in. The chain a wallet's
 * client reports plays no part: the order is read through the page's scan
 * client, never through the wallet.
 */
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const w = vi.hoisted(() => ({
    address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as `0x${string}`,
    client: undefined as Record<string, unknown> | undefined,
    write: vi.fn(),
    orderReads: [] as number[],
    restores: [] as number[],
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => w.address, client: () => w.client, chainId: 11155111 }, {
    useWriteContract: () => ({ writeContractAsync: w.write, data: undefined, isPending: false }),
    useWaitForTransactionReceipt: () => ({ isLoading: false, isSuccess: false }),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { coordinator: () => "0x00000000000000000000000000000000000a7701" }));
vi.mock("@/lib/core/indexer", () => ({
    getAllOrderCommitted: async (chainId: number) => {
        w.orderReads.push(chainId);
        return [(await import("./__fixtures__/coreLogs")).commitmentRow(`0x${"0d".repeat(32)}`,
            (await import("../support/madeUpCommitment")).madeUpCommitment({ checkoutHash: `0x${"cc".repeat(32)}` }))];
    },
    getStringArg: (log: { args: Record<string, unknown> }, key: string) => String(log.args[key]),
}));
vi.mock("@/lib/core/signedCommitment", () => ({
    // The row the page's endpoint returned is taken as it hashes; the chain id
    // it is hashed under is the one recorded.
    committedRowCommitment: ({ orderHash: _orderHash, ...c }: { orderHash: string } & Record<string, unknown>, chainId: number) => { w.restores.push(chainId); return c; },
}));

import { useAttestationCoordinatorActions } from "@/lib/core/useAttestationCoordinatorActions";

async function attestCaught(): Promise<unknown> {
    const { result } = renderHook(() => useAttestationCoordinatorActions());
    let caught: unknown;
    await act(async () => {
        try {
            await result.current.submitAttestation("buyer", { orderHash: `0x${"0d".repeat(32)}`, clauseId: `0x${"ab".repeat(32)}`, stage: 0 });
        } catch (e) {
            caught = e;
        }
    });
    return caught;
}

describe("useAttestationCoordinatorActions — the chain id is the page's", () => {
    it("a wallet client that reports no chain: the order is read and restored under the page's chain id", async () => {
        w.client = { readContract: vi.fn(), simulateContract: vi.fn() };
        w.orderReads = [];
        w.restores = [];
        await attestCaught();
        expect(w.orderReads).toEqual([11155111]);
        expect(w.restores).toEqual([11155111]);
    });

    it("a wallet client on another chain: the order is still read and restored under the page's chain id", async () => {
        w.client = { chain: { id: 1 }, readContract: vi.fn(), simulateContract: vi.fn() };
        w.orderReads = [];
        w.restores = [];
        await attestCaught();
        expect(w.orderReads).toEqual([11155111]);
        expect(w.restores).toEqual([11155111]);
    });
});
