/**
 * useApproveThenAct — the pending action fires on the approval's success and
 * never on a LATER approval's success once its own approval was refused. A
 * wagmi refusal is asynchronous: `approve()` returns normally and the error
 * arrives as `isApproveError`. A mined approve that REVERTED reads as a
 * receipt with status "reverted": `useTokenApproval` reports that as the
 * error, never the success, so the pended action is dropped.
 */
import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useApproveThenAct } from "@/hooks/useApproveThenAct";
import useTokenApproval from "@/lib/core/useTokenApproval";

// The wagmi surface `useTokenApproval` reads, driven per test: the allowance
// read, the approve mutation, and the approve's receipt query.
const wagmiState = vi.hoisted(() => ({
    approveHash: undefined as `0x${string}` | undefined,
    receipt: { data: undefined as { status: "success" | "reverted" } | undefined, isLoading: false, isSuccess: false, isError: false },
    writeContract: (() => {}) as (args: unknown) => void,
}));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => ({ simulateContract: async () => ({}) }) }, {
    useReadContract: () => ({ data: 0n, isFetched: true, isRefetching: false, refetch: vi.fn() }),
    useWriteContract: () => ({ writeContract: wagmiState.writeContract, data: wagmiState.approveHash, isPending: false, isError: false }),
    useWaitForTransactionReceipt: () => wagmiState.receipt,
}));

type Props = { isApproveSuccess: boolean; isApproveError: boolean };

function setup(approve = vi.fn()) {
    const hook = renderHook(
        ({ isApproveSuccess, isApproveError }: Props) =>
            useApproveThenAct({ needsApproval: () => true, approve, isApproveSuccess, isApproveError }),
        { initialProps: { isApproveSuccess: false, isApproveError: false } },
    );
    return { ...hook, approve };
}

describe("useApproveThenAct", () => {
    it("runs the action at once when the allowance covers the amount", () => {
        const approve = vi.fn();
        const act = vi.fn();
        const { result } = renderHook(() =>
            useApproveThenAct({ needsApproval: () => false, approve, isApproveSuccess: false, isApproveError: false }));
        result.current.runWithApproval(5n, act);
        expect(act).toHaveBeenCalledTimes(1);
        expect(approve).not.toHaveBeenCalled();
    });

    it("pends the action until the approval confirms, approving exactly the shown total", () => {
        const act = vi.fn();
        const { result, rerender, approve } = setup();
        result.current.runWithApproval(5n, act);
        expect(approve).toHaveBeenCalledWith(5n);
        expect(act).not.toHaveBeenCalled();
        rerender({ isApproveSuccess: true, isApproveError: false });
        expect(act).toHaveBeenCalledTimes(1);
    });

    it("drops the pending action when the wallet refuses the approval asynchronously", () => {
        const refused = vi.fn();
        const { result, rerender } = setup();
        result.current.runWithApproval(5n, refused);
        // The refusal arrives later, as the mutation's error state.
        rerender({ isApproveSuccess: false, isApproveError: true });
        // A later, unrelated approval confirms — the refused action stays dropped.
        rerender({ isApproveSuccess: false, isApproveError: false });
        rerender({ isApproveSuccess: true, isApproveError: false });
        expect(refused).not.toHaveBeenCalled();
    });

    it("a retry after a refusal fires the retried action on its success", () => {
        const refused = vi.fn();
        const retried = vi.fn();
        const { result, rerender } = setup();
        result.current.runWithApproval(5n, refused);
        rerender({ isApproveSuccess: false, isApproveError: true });
        // The retry is pended while the previous error still stands; the new
        // send resets it, then the approval confirms.
        result.current.runWithApproval(5n, retried);
        rerender({ isApproveSuccess: false, isApproveError: false });
        rerender({ isApproveSuccess: true, isApproveError: false });
        expect(refused).not.toHaveBeenCalled();
        expect(retried).toHaveBeenCalledTimes(1);
    });

    it("clears the pending action on a synchronous approve() throw and rethrows", () => {
        const act = vi.fn();
        const { result, rerender } = setup(vi.fn(() => { throw new Error("no wallet"); }));
        expect(() => result.current.runWithApproval(5n, act)).toThrow("no wallet");
        rerender({ isApproveSuccess: true, isApproveError: false });
        expect(act).not.toHaveBeenCalled();
    });
});

describe("useApproveThenAct — ensureApproval, the awaitable step an accept flow runs after its confirm", () => {
    it("resolves at once and approves nothing when the allowance covers the amount", async () => {
        const approve = vi.fn();
        const { result } = renderHook(() =>
            useApproveThenAct({ needsApproval: () => false, approve, isApproveSuccess: false, isApproveError: false }));
        await expect(result.current.ensureApproval(5n)).resolves.toBeUndefined();
        expect(approve).not.toHaveBeenCalled();
    });

    it("approves exactly the shown total and resolves once the approval confirms", async () => {
        const { result, rerender, approve } = setup();
        let settled = false;
        const step = result.current.ensureApproval(5n).then(() => { settled = true; });
        expect(approve).toHaveBeenCalledWith(5n);
        await Promise.resolve();
        expect(settled).toBe(false);
        rerender({ isApproveSuccess: true, isApproveError: false });
        await step;
        expect(settled).toBe(true);
    });

    it("rejects when the approval is refused or fails, so the flow broadcasts nothing", async () => {
        const { result, rerender } = setup();
        const step = result.current.ensureApproval(5n);
        rerender({ isApproveSuccess: false, isApproveError: true });
        await expect(step).rejects.toThrow(/bond approval/i);
    });

    it("rejects on a synchronous approve() throw", async () => {
        const { result } = setup(vi.fn(() => { throw new Error("no wallet"); }));
        await expect(result.current.ensureApproval(5n)).rejects.toThrow("no wallet");
    });
});

describe("useTokenApproval → useApproveThenAct — a reverted approve", () => {
    const TOKEN = "0x00000000000000000000000000000000000000aa" as const;
    const OWNER = "0x00000000000000000000000000000000000000bb" as const;
    const SPENDER = "0x00000000000000000000000000000000000000cc" as const;

    /** Both hooks composed as the order surfaces compose them. */
    function composed() {
        return renderHook(() => {
            const approval = useTokenApproval({ tokenAddress: TOKEN, owner: OWNER, spender: SPENDER });
            const { runWithApproval } = useApproveThenAct({
                needsApproval: approval.needsApproval,
                approve: approval.approve,
                isApproveSuccess: approval.isApproveSuccess,
                isApproveError: approval.isApproveError,
            });
            return { approval, runWithApproval };
        });
    }

    function mined(status: "success" | "reverted") {
        wagmiState.approveHash = "0x01";
        wagmiState.receipt = { data: { status }, isLoading: false, isSuccess: true, isError: false };
    }

    it("a receipt with status reverted is the error, not the success, and the action never fires", async () => {
        wagmiState.approveHash = undefined;
        wagmiState.receipt = { data: undefined, isLoading: false, isSuccess: false, isError: false };
        wagmiState.writeContract = vi.fn();
        const act = vi.fn();
        const { result, rerender } = composed();
        result.current.runWithApproval(5n, act);
        // The approve is simulated before it is sent, so the send lands a tick later.
        await waitFor(() => expect(wagmiState.writeContract).toHaveBeenCalledTimes(1));

        mined("reverted");
        rerender();
        expect(result.current.approval.isApproveSuccess).toBe(false);
        expect(result.current.approval.isApproveError).toBe(true);
        expect(act).not.toHaveBeenCalled();

        // A later approval's success does not resurrect the dropped action.
        mined("success");
        rerender();
        expect(act).not.toHaveBeenCalled();
    });

    it("a receipt with status success is the success, and the pended action fires", async () => {
        wagmiState.approveHash = undefined;
        wagmiState.receipt = { data: undefined, isLoading: false, isSuccess: false, isError: false };
        wagmiState.writeContract = vi.fn();
        const act = vi.fn();
        const { result, rerender } = composed();
        result.current.runWithApproval(5n, act);
        await waitFor(() => expect(wagmiState.writeContract).toHaveBeenCalledTimes(1));

        mined("success");
        rerender();
        expect(result.current.approval.isApproveSuccess).toBe(true);
        expect(result.current.approval.isApproveError).toBe(false);
        expect(act).toHaveBeenCalledTimes(1);
    });
});
