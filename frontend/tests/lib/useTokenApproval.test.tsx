/**
 * useTokenApproval — the ERC-20 approval every bond and funding surface sends:
 * the allowance it reads is the owner's for the spender on the token, the
 * write it sends is `approve(spender, amount)` on that token, and only a
 * receipt whose status is "success" is the approval's success — a reverted
 * receipt, a refused send or an unreadable receipt is its error.
 *
 * Like every other write (`contractWriteSites.test.tsx`), the approve is
 * simulated before it is sent, and a simulation that reverts sends nothing and
 * is the approval's error; the send names the page's chain (`chainId`); the
 * outcome of a sent approve is read from the mutation and receipt states below.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { ERC20_ABI } from "@/lib/core/contracts";
import { activeChain } from "@/lib/shared/chains";

// The wagmi surface the hook reads, driven per test: the allowance read, the
// approve mutation, and the approve's receipt query; each call's config is
// recorded so a test sees what was read and written.
vi.mock("wagmi", async () => (await import("../support/tokenApprovalWagmi")).approvalWagmiMock());

import useTokenApproval from "@/lib/core/useTokenApproval";
import { approvalWagmi, resetApprovalWagmi } from "../support/tokenApprovalWagmi";

const TOKEN = `0x${"7e".repeat(20)}` as `0x${string}`;
const OWNER = `0x${"0a".repeat(20)}` as `0x${string}`;
const SPENDER = `0x${"5b".repeat(20)}` as `0x${string}`;
const APPROVE_TX = `0x${"77".repeat(32)}` as `0x${string}`;

beforeEach(resetApprovalWagmi);

describe("useTokenApproval — what it reads and writes", () => {
    it("reads the owner's allowance for the spender on the token", () => {
        renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER }));
        expect(approvalWagmi.readConfigs.at(-1)).toMatchObject({
            address: TOKEN, abi: ERC20_ABI, functionName: "allowance", args: [OWNER, SPENDER], query: { enabled: true },
        });
    });

    it("reads nothing until the owner and the token are known", () => {
        renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: undefined, spender: SPENDER }));
        expect(approvalWagmi.readConfigs.at(-1)).toMatchObject({ query: { enabled: false } });
    });

    it("simulates approve(spender, amount) on the token, then sends it on the page's chain", async () => {
        const { result } = renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER }));
        await act(async () => { await result.current.approve(1234n); });
        const call = { address: TOKEN, abi: ERC20_ABI, functionName: "approve", args: [SPENDER, 1234n] };
        expect(approvalWagmi.simulateContract).toHaveBeenCalledTimes(1);
        // The simulation runs as the owner, the account the approve will be sent from.
        expect(approvalWagmi.simulateContract).toHaveBeenCalledWith(expect.objectContaining({ ...call, account: OWNER }));
        expect(approvalWagmi.writeContract).toHaveBeenCalledTimes(1);
        // The send names the page's chain, so a mismatch is refused in the page, before the wallet prompt.
        expect(approvalWagmi.writeContract).toHaveBeenCalledWith({ ...call, chainId: activeChain.id });
        const simulateOrder = (approvalWagmi.simulateContract as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
        const writeOrder = (approvalWagmi.writeContract as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
        expect(simulateOrder).toBeLessThan(writeOrder);
        expect(result.current.isApproveError).toBe(false);
    });

    it("names the approve call it sends, as the owner, for a gas cost read before the send", () => {
        const { result } = renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER }));
        expect(result.current.approveCall(1234n)).toEqual({ address: TOKEN, abi: ERC20_ABI, functionName: "approve", args: [SPENDER, 1234n], account: OWNER });
        const { result: noOwner } = renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: undefined, spender: SPENDER }));
        expect(noOwner.current.approveCall(1234n)).toBeNull();
    });

    it("a simulation that reverts sends nothing and is the approval's error", async () => {
        approvalWagmi.simulateContract = vi.fn(async () => { throw new Error("execution reverted"); });
        const { result } = renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER }));
        await act(async () => { await result.current.approve(1234n); });
        expect(approvalWagmi.writeContract).not.toHaveBeenCalled();
        expect(result.current.isApproveError).toBe(true);
    });

    it("sends nothing with no token", async () => {
        const { result } = renderHook(() => useTokenApproval({ tokenAddress: undefined, owner: OWNER, spender: SPENDER }));
        await expect(result.current.approve(1234n)).resolves.toBeUndefined();
        expect(approvalWagmi.simulateContract).not.toHaveBeenCalled();
        expect(approvalWagmi.writeContract).not.toHaveBeenCalled();
    });

    it("with the spender not yet known: nothing is read, and approve sends nothing", async () => {
        const { result } = renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: undefined }));
        expect(approvalWagmi.readConfigs.at(-1)).toMatchObject({ query: { enabled: false } });
        await act(async () => { await result.current.approve(1234n); });
        expect(approvalWagmi.simulateContract).not.toHaveBeenCalled();
        expect(approvalWagmi.writeContract).not.toHaveBeenCalled();
    });

    it("with no owner to simulate as, approve sends nothing and is the approval's error", async () => {
        const { result } = renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: undefined, spender: SPENDER }));
        await act(async () => { await result.current.approve(1234n); });
        expect(approvalWagmi.writeContract).not.toHaveBeenCalled();
        expect(result.current.isApproveError).toBe(true);
    });

    it("an approve tried again after a reverted simulation clears the error and is sent", async () => {
        approvalWagmi.simulateContract = vi.fn()
            .mockRejectedValueOnce(new Error("execution reverted"))
            .mockResolvedValueOnce({});
        const { result } = renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER }));
        await act(async () => { await result.current.approve(1234n); });
        expect(result.current.isApproveError).toBe(true);
        await act(async () => { await result.current.approve(1234n); });
        expect(result.current.isApproveError).toBe(false);
        expect(approvalWagmi.writeContract).toHaveBeenCalledTimes(1);
        expect(approvalWagmi.writeContract).toHaveBeenCalledWith(expect.objectContaining({ args: [SPENDER, 1234n] }));
    });

    it("waits for the receipt of the approve it sent", () => {
        approvalWagmi.write = { data: APPROVE_TX, isPending: false, isError: false };
        renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER }));
        expect(approvalWagmi.receiptConfigs.at(-1)).toEqual({ hash: APPROVE_TX });
    });
});

describe("useTokenApproval — the approval's outcome is the receipt's status", () => {
    it("a success receipt is the success, and the allowance is read again", () => {
        approvalWagmi.receipt = { data: { status: "success" }, isLoading: false, isSuccess: true, isError: false };
        const { result } = renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER }));
        expect(result.current.isApproveSuccess).toBe(true);
        expect(result.current.isApproveError).toBe(false);
        expect(approvalWagmi.allowance.refetch).toHaveBeenCalled();
    });

    it("a reverted receipt is the error, never the success, and reads nothing again", () => {
        approvalWagmi.receipt = { data: { status: "reverted" }, isLoading: false, isSuccess: true, isError: false };
        const { result } = renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER }));
        expect(result.current.isApproveSuccess).toBe(false);
        expect(result.current.isApproveError).toBe(true);
        expect(approvalWagmi.allowance.refetch).not.toHaveBeenCalled();
    });

    it("a refused send and an unreadable receipt are each the error", () => {
        approvalWagmi.write = { data: undefined, isPending: false, isError: true };
        expect(renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER })).result.current.isApproveError).toBe(true);
        approvalWagmi.write = { data: APPROVE_TX, isPending: false, isError: false };
        approvalWagmi.receipt = { data: undefined, isLoading: false, isSuccess: false, isError: true };
        expect(renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER })).result.current.isApproveError).toBe(true);
    });

    it("needs an approval while the allowance is unknown or short, not once it covers the amount", () => {
        const { result, rerender } = renderHook(() => useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER }));
        expect(result.current.needsApproval(10n)).toBe(true);
        approvalWagmi.allowance = { ...approvalWagmi.allowance, data: 9n, isFetched: true };
        rerender();
        expect(result.current.needsApproval(10n)).toBe(true);
        approvalWagmi.allowance = { ...approvalWagmi.allowance, data: 10n, isFetched: true };
        rerender();
        expect(result.current.needsApproval(10n)).toBe(false);
    });
});
