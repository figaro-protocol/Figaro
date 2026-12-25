/**
 * The wagmi surface `useTokenApproval` reads, driven per test: the allowance
 * read, the approve mutation, the approve's simulation and the approve's
 * receipt query. Each read's and each receipt query's config is recorded, so
 * a test sees what was read and waited for.
 *
 * The state is this module's one object, so the test and the stand-in hold
 * the same one. Vitest hoists `vi.mock` above the imports, so the stand-in is
 * reached from an async factory, and the state by a plain import:
 *
 *     vi.mock("wagmi", async () => (await import("../support/tokenApprovalWagmi")).approvalWagmiMock());
 *     import { approvalWagmi, resetApprovalWagmi } from "../support/tokenApprovalWagmi";
 *
 *     beforeEach(resetApprovalWagmi);
 *
 * It imports no site module.
 */
import { vi } from "vitest";
import { wagmiMock } from "./wagmiMock";

type Receipt = { status: "success" | "reverted" };

export interface ApprovalWagmi {
    /** `useReadContract`'s answer: the owner's allowance for the spender. */
    allowance: { data: bigint | undefined; isFetched: boolean; isRefetching: boolean; refetch: () => void };
    /** `useWriteContract`'s mutation state; `data` is the approve's hash once sent. */
    write: { data: `0x${string}` | undefined; isPending: boolean; isError: boolean };
    /** `useWaitForTransactionReceipt`'s answer for the approve. */
    receipt: { data: Receipt | undefined; isLoading: boolean; isSuccess: boolean; isError: boolean };
    /** The wallet's send. */
    writeContract: (args: unknown) => void;
    /** The public client's simulation of the approve, before it is sent. */
    simulateContract: (config: unknown) => Promise<unknown>;
    /** Each config `useReadContract` was called with. */
    readConfigs: unknown[];
    /** Each config `useWaitForTransactionReceipt` was called with. */
    receiptConfigs: unknown[];
}

export const approvalWagmi = {} as ApprovalWagmi;

/** Nothing read, nothing sent, no receipt; fresh spies and empty records. */
export function resetApprovalWagmi(): void {
    approvalWagmi.allowance = { data: undefined, isFetched: false, isRefetching: false, refetch: vi.fn() };
    approvalWagmi.write = { data: undefined, isPending: false, isError: false };
    approvalWagmi.receipt = { data: undefined, isLoading: false, isSuccess: false, isError: false };
    approvalWagmi.writeContract = vi.fn();
    approvalWagmi.simulateContract = vi.fn(async () => ({}));
    approvalWagmi.readConfigs = [];
    approvalWagmi.receiptConfigs = [];
}
resetApprovalWagmi();

/** The approve was sent as `hash` and mined, with a receipt of `status`. */
export function mined(status: Receipt["status"], hash: `0x${string}` = "0x01"): void {
    approvalWagmi.write = { data: hash, isPending: false, isError: false };
    approvalWagmi.receipt = { data: { status }, isLoading: false, isSuccess: true, isError: false };
}

/** The `wagmi` stand-in over `approvalWagmi`. */
export function approvalWagmiMock() {
    return wagmiMock({ client: () => ({ simulateContract: (config: unknown) => approvalWagmi.simulateContract(config) }) }, {
        useReadContract: (config: unknown) => { approvalWagmi.readConfigs.push(config); return approvalWagmi.allowance; },
        useWriteContract: () => ({ writeContract: approvalWagmi.writeContract, ...approvalWagmi.write }),
        useWaitForTransactionReceipt: (config: unknown) => { approvalWagmi.receiptConfigs.push(config); return approvalWagmi.receipt; },
    });
}
