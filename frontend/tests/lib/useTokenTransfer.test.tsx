/**
 * useTokenTransfer — a wallet sending its own balance of a token: the write
 * it sends is `transfer(to, amount)` on that token, from the owner, simulated
 * first and sent on the page's chain, and only a `success` receipt is a sent
 * transfer. A simulation that reverts sends nothing; a mined-but-reverted
 * transfer is an error; with no owner or no token nothing is simulated.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { erc20Abi } from "viem";
import { activeChain } from "@/lib/shared/chains";

const w = vi.hoisted(() => ({
    simulateContract: (async (_config: unknown) => ({})) as (config: unknown) => Promise<unknown>,
    waitForTransactionReceipt: (async (_args: unknown) => ({ status: "success" })) as (args: unknown) => Promise<{ status: string }>,
    writeContractAsync: (async (_config: unknown) => "0x") as (config: unknown) => Promise<`0x${string}`>,
}));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({
    client: () => ({
        simulateContract: (config: unknown) => w.simulateContract(config),
        waitForTransactionReceipt: (args: unknown) => w.waitForTransactionReceipt(args),
    }),
}, {
    useWriteContract: () => ({ writeContractAsync: (config: unknown) => w.writeContractAsync(config) }),
}));

import useTokenTransfer from "@/lib/core/useTokenTransfer";

const TOKEN = `0x${"7e".repeat(20)}` as `0x${string}`;
const OWNER = `0x${"0a".repeat(20)}` as `0x${string}`;
const TO = `0x${"5b".repeat(20)}` as `0x${string}`;
const TX = `0x${"77".repeat(32)}` as `0x${string}`;

beforeEach(() => {
    w.simulateContract = vi.fn(async () => ({}));
    w.waitForTransactionReceipt = vi.fn(async () => ({ status: "success" }));
    w.writeContractAsync = vi.fn(async () => TX);
});

describe("useTokenTransfer", () => {
    it("useTokenTransfer simulates transfer(to, amount) on the token from the owner, then sends it on the page's chain", async () => {
        const { result } = renderHook(() => useTokenTransfer({ tokenAddress: TOKEN, owner: OWNER }));
        let hash: string | undefined;
        await act(async () => { hash = await result.current.transfer(TO, 1234n); });
        const call = { address: TOKEN, abi: erc20Abi, functionName: "transfer", args: [TO, 1234n], account: OWNER };
        expect(w.simulateContract).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(call));
        expect(w.writeContractAsync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...call, chainId: activeChain.id }));
        expect(w.waitForTransactionReceipt).toHaveBeenCalledWith({ hash: TX, onReplaced: expect.any(Function) });
        expect(hash).toBe(TX);
        expect(result.current.isSending).toBe(false);
    });

    it("a transfer whose simulation reverts is never sent", async () => {
        w.simulateContract = vi.fn(async () => { throw new Error("ERC20: transfer amount exceeds balance"); });
        const { result } = renderHook(() => useTokenTransfer({ tokenAddress: TOKEN, owner: OWNER }));
        await act(async () => {
            await expect(result.current.transfer(TO, 1234n)).rejects.toThrow();
        });
        expect(w.writeContractAsync).not.toHaveBeenCalled();
    });

    it("a mined-but-reverted transfer is an error, never a sent one", async () => {
        w.waitForTransactionReceipt = vi.fn(async () => ({ status: "reverted" }));
        const { result } = renderHook(() => useTokenTransfer({ tokenAddress: TOKEN, owner: OWNER }));
        await act(async () => {
            await expect(result.current.transfer(TO, 1n)).rejects.toThrow(/no tokens moved/);
        });
    });

    it("with no owner, nothing is simulated or sent", async () => {
        const { result } = renderHook(() => useTokenTransfer({ tokenAddress: TOKEN, owner: undefined }));
        await act(async () => {
            await expect(result.current.transfer(TO, 1n)).rejects.toThrow(/Connect a wallet/);
        });
        expect(w.simulateContract).not.toHaveBeenCalled();
        expect(w.writeContractAsync).not.toHaveBeenCalled();
    });

    it("transferCall is the exact call transfer sends, and null with no owner", async () => {
        const { result } = renderHook(() => useTokenTransfer({ tokenAddress: TOKEN, owner: OWNER }));
        const priced = result.current.transferCall(TO, 1234n);
        await act(async () => { await result.current.transfer(TO, 1234n); });
        expect(priced).toEqual((w.simulateContract as ReturnType<typeof vi.fn>).mock.calls[0][0]);
        const { result: none } = renderHook(() => useTokenTransfer({ tokenAddress: TOKEN, owner: undefined }));
        expect(none.current.transferCall(TO, 1234n)).toBeNull();
    });
});
