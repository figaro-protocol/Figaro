import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
    address: "0x1234567890123456789012345678901234567890" as `0x${string}` | undefined,
    balance: 0n as bigint | undefined,
    allowance: 0n as bigint | undefined,
    decimals: 18,
    needsApproval: vi.fn<(amount?: bigint) => boolean>(),
    approve: vi.fn(async (_amount: bigint) => undefined),
    /** The public client the gas cost is read through. */
    client: { chain: { id: 31337 } } as unknown,
    onApprovalComplete: vi.fn(),
    onCancel: vi.fn(),
    isApprovePending: false,
    isApproveConfirming: false,
    isApproveError: false,
    /** What the component handed the approval hook: the token, the owner and the spender. */
    approvalArgs: [] as unknown[],
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => mocks.address, client: () => mocks.client }, {
    useReadContract: (options: { functionName?: string }) => {
        if (options.functionName === "balanceOf") {
            return { data: mocks.balance, status: mocks.balance === undefined ? "pending" : "success" };
        }
        return { data: undefined };
    },
}));

vi.mock("@/lib/core/useTokenApproval", () => ({
    __esModule: true,
    default: (args: unknown) => (mocks.approvalArgs.push(args), {
        allowance: mocks.allowance,
        needsApproval: mocks.needsApproval,
        approve: mocks.approve,
        approveCall: (amount: bigint) => ({ address: "0x2222222222222222222222222222222222222222", abi: [], functionName: "approve", args: ["0x1111111111111111111111111111111111111111", amount], account: mocks.address }),
        isApprovePending: mocks.isApprovePending,
        isApproveConfirming: mocks.isApproveConfirming,
        isApproveError: mocks.isApproveError,
    }),
}));

vi.mock("@/lib/core/useTokenDecimals", () => ({
    __esModule: true,
    default: () => ({
        decimals: mocks.decimals,
        loading: false,
    }),
}));

import { TokenApprovalFlow } from "@/components/runtime/TokenApprovalFlow";

describe("TokenApprovalFlow", () => {
    beforeEach(() => {
        mocks.address = "0x1234567890123456789012345678901234567890";
        mocks.balance = 0n;
        mocks.allowance = 0n;
        mocks.decimals = 18;
        mocks.needsApproval.mockReset();
        mocks.approve.mockReset();
        mocks.onApprovalComplete.mockReset();
        mocks.onCancel.mockReset();
        mocks.isApprovePending = false;
        mocks.isApproveConfirming = false;
        mocks.isApproveError = false;
        mocks.approvalArgs = [];
        mocks.client = { chain: { id: 31337 } };
    });

    it("calls onApprovalComplete when allowance already covers the bond", async () => {
        mocks.balance = 500n;
        mocks.allowance = 250n;
        mocks.needsApproval.mockReturnValue(false);

        render(
            <TokenApprovalFlow
                tokenAddress={"0x2222222222222222222222222222222222222222"}
                spender={"0x1111111111111111111111111111111111111111"}
                requiredAmount={100n}
                onApprovalComplete={mocks.onApprovalComplete}
            />,
        );

        await waitFor(() => {
            expect(mocks.onApprovalComplete).toHaveBeenCalledTimes(1);
        });

        expect(screen.getByText(/Payment authorized/i)).toBeInTheDocument();
    });

    it("approves a buffered amount through the shared approval hook", async () => {
        const user = userEvent.setup();
        mocks.balance = 5000n;
        mocks.allowance = 0n;
        mocks.decimals = 2;
        mocks.needsApproval.mockReturnValue(true);

        render(
            <TokenApprovalFlow
                tokenAddress={"0x2222222222222222222222222222222222222222"}
                spender={"0x1111111111111111111111111111111111111111"}
                requiredAmount={100n}
                onApprovalComplete={mocks.onApprovalComplete}
                onCancel={mocks.onCancel}
            />,
        );

        expect(screen.getByText(/Deposit amount: 1/i)).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Authorize Payment" }));

        await waitFor(() => {
            expect(mocks.approve).toHaveBeenCalledWith(100n);
        });
        // The allowance is raised from the connected wallet, for the token of
        // the bond, to the contract that pulls it, and to no other.
        expect(mocks.approvalArgs.at(-1)).toEqual({
            tokenAddress: "0x2222222222222222222222222222222222222222",
            owner: "0x1234567890123456789012345678901234567890",
            spender: "0x1111111111111111111111111111111111111111",
        });
    });

    it("shows insufficient-balance errors using token decimals", () => {
        mocks.balance = 50n;
        mocks.allowance = 0n;
        mocks.decimals = 2;
        mocks.needsApproval.mockReturnValue(true);

        render(
            <TokenApprovalFlow
                tokenAddress={"0x2222222222222222222222222222222222222222"}
                spender={"0x1111111111111111111111111111111111111111"}
                requiredAmount={100n}
                onApprovalComplete={mocks.onApprovalComplete}
            />,
        );

        expect(screen.getByText(/Insufficient balance/i)).toBeInTheDocument();
        expect(screen.getByText(/Required: 1/i)).toBeInTheDocument();
        expect(screen.getByText(/Available: 0.5/i)).toBeInTheDocument();
    });

    // A bond funded at commit — the coordinator's swap delivers the
    // denomination in the same transaction FigaroCore pulls it — needs the
    // allowance, never the balance: the party approves at zero and the leg
    // supplies what the pull takes.
    it("offers the authorize step at a short balance when the bond is funded at commit", () => {
        mocks.balance = 0n;
        mocks.allowance = 0n;
        mocks.needsApproval.mockReturnValue(true);

        render(
            <TokenApprovalFlow
                tokenAddress={"0x2222222222222222222222222222222222222222"}
                spender={"0x1111111111111111111111111111111111111111"}
                requiredAmount={100n}
                onApprovalComplete={mocks.onApprovalComplete}
                fundedAtCommit
            />,
        );

        expect(screen.queryByText(/Insufficient balance/i)).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Authorize Payment" })).toBeInTheDocument();
    });

    it("completes at a short balance when the bond is funded at commit and the allowance covers it", async () => {
        mocks.balance = 0n;
        mocks.allowance = 250n;
        mocks.needsApproval.mockReturnValue(false);

        render(
            <TokenApprovalFlow
                tokenAddress={"0x2222222222222222222222222222222222222222"}
                spender={"0x1111111111111111111111111111111111111111"}
                requiredAmount={100n}
                onApprovalComplete={mocks.onApprovalComplete}
                fundedAtCommit
            />,
        );

        await waitFor(() => {
            expect(mocks.onApprovalComplete).toHaveBeenCalledTimes(1);
        });
        expect(screen.queryByText(/Insufficient balance/i)).not.toBeInTheDocument();
    });

    it("surfaces short approval errors from the shared failure helper", async () => {
        const user = userEvent.setup();
        mocks.balance = 5000n;
        mocks.allowance = 0n;
        mocks.needsApproval.mockReturnValue(true);
        mocks.approve.mockImplementation(async () => {
            throw { shortMessage: "Allowance call failed", message: "long approval failure" };
        });

        render(
            <TokenApprovalFlow
                tokenAddress={"0x2222222222222222222222222222222222222222"}
                spender={"0x1111111111111111111111111111111111111111"}
                requiredAmount={100n}
                onApprovalComplete={mocks.onApprovalComplete}
            />,
        );

        await user.click(screen.getByRole("button", { name: "Authorize Payment" }));

        await waitFor(() => {
            expect(screen.getByText("Allowance call failed")).toBeInTheDocument();
        });
    });

    it("names a refused or reverted approval in the error entry, never the authorize step alone", () => {
        mocks.balance = 5000n;
        mocks.allowance = 0n;
        mocks.needsApproval.mockReturnValue(true);
        mocks.isApproveError = true;

        render(
            <TokenApprovalFlow
                tokenAddress={"0x2222222222222222222222222222222222222222"}
                spender={"0x1111111111111111111111111111111111111111"}
                requiredAmount={100n}
                onApprovalComplete={mocks.onApprovalComplete}
            />,
        );

        expect(screen.getByText(/did not go through/i)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Authorize Payment" })).not.toBeInTheDocument();
        expect(mocks.onApprovalComplete).not.toHaveBeenCalled();
    });
    it("shows the approval's gas cost beside the authorize step, read for that exact approval", async () => {
        mocks.balance = 5000n;
        mocks.allowance = 0n;
        mocks.needsApproval.mockReturnValue(true);
        const estimated: unknown[] = [];
        mocks.client = {
            chain: { id: 31337 },
            estimateContractGas: async (config: unknown) => (estimated.push(config), 46_000n),
            getGasPrice: async () => 3_000_000_000n,
        };

        render(
            <TokenApprovalFlow
                tokenAddress={"0x2222222222222222222222222222222222222222"}
                spender={"0x1111111111111111111111111111111111111111"}
                requiredAmount={100n}
                onApprovalComplete={mocks.onApprovalComplete}
            />,
        );

        expect(await screen.findByTestId("approval-gas-cost-figure")).toHaveTextContent(/^0\.000138$/);
        expect(estimated).toEqual([expect.objectContaining({
            functionName: "approve",
            args: ["0x1111111111111111111111111111111111111111", 100n],
            account: "0x1234567890123456789012345678901234567890",
        })]);
    });
});
