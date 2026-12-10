import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

/**
 * The split interfaces form an open set. A builder registers a reader for a
 * splitter shaped unlike the default one, and the panel, through the real
 * actions hook, builds that reader's call for a contract that answers it,
 * with no other change to code. Whether a contract answers is read from the
 * chain: here the second reader asks the contract's `supportsInterface`.
 * A contract no reader answers is offered no split.
 */

const OWNER = "0x00000000000000000000000000000000000000aa" as const;
const TOKEN = "0x00000000000000000000000000000000000007ed" as const;
const RECIPIENT = "0x0000000000000000000000000000000000005e11" as const;
/** A contract that answers the second reader, and one that answers none. */
const STRUCT_SPLITTER = "0x0000000000000000000000000000000000057c75" as const;
const SILENT = "0x0000000000000000000000000000000000005110" as const;
/** The interface id the second reader asks for. */
const STRUCT_SPLIT_ID = "0x5ab1e7e5";

/** A splitter shaped otherwise: one array of (recipient, amount) pairs, then
 *  the token. A mock ABI; no such contract is built. */
const STRUCT_SPLIT_ABI = [
    {
        type: "function",
        name: "splitPayments",
        stateMutability: "nonpayable",
        inputs: [
            {
                name: "payments",
                type: "tuple[]",
                components: [
                    { name: "to", type: "address" },
                    { name: "amount", type: "uint256" },
                ],
            },
            { name: "token", type: "address" },
        ],
        outputs: [],
    },
    {
        type: "function",
        name: "supportsInterface",
        stateMutability: "view",
        inputs: [{ name: "interfaceId", type: "bytes4" }],
        outputs: [{ name: "", type: "bool" }],
    },
] as const;

vi.mock("@/lib/core/useTokenDecimals", () => ({ default: () => ({ decimals: 6, ready: true, loading: false }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "USDC" }) }));
// The allowance already covers the total, so the gas line prices the split.
vi.mock("@/lib/core/useTokenApproval", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/useTokenApproval")>()),
    default: () => ({ allowanceKnown: true, needsApproval: () => false }),
}));

// The page's public client, one object as wagmi's is. Each contract holds
// code; only the struct splitter says it supports the second interface.
const estimated: Array<{ address: string; functionName: string; args: unknown[] }> = [];
const client = {
    chain: { id: 31337 },
    getCode: async () => "0x6080604052",
    readContract: async ({ address, functionName, args }: { address: string; functionName: string; args?: readonly unknown[] }) => {
        if (functionName !== "supportsInterface") throw new Error("not a view of this contract");
        return address === STRUCT_SPLITTER && args?.[0] === STRUCT_SPLIT_ID;
    },
    estimateContractGas: async (config: { address: string; functionName: string; args: unknown[] }) => { estimated.push(config); return 60_000n; },
    getGasPrice: async () => 1_000_000_000n,
};
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => OWNER, client: () => client }, {
    useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));

import { PayoutRoutingPanel } from "@/components/runtime/PayoutRoutingPanel";
import { registerPayoutSplitReader } from "@/lib/composability/payoutRouting";
import { writePayoutRoutingContract } from "@/lib/composability/payoutRoutingSetting";

registerPayoutSplitReader("recipient-amount-pairs", {
    answers: async ({ address, readContract }) =>
        (await readContract({ address, abi: STRUCT_SPLIT_ABI, functionName: "supportsInterface", args: [STRUCT_SPLIT_ID] })) === true,
    splitCall: (token, legs) => ({
        abi: STRUCT_SPLIT_ABI,
        functionName: "splitPayments",
        args: [legs.map((l) => ({ to: l.recipient, amount: l.amount })), token],
    }),
});

describe("PayoutRoutingPanel — an open set of split interfaces", () => {
    beforeEach(() => {
        window.localStorage.clear();
        estimated.length = 0;
    });

    it("builds the call of the reader that answers the named contract", async () => {
        writePayoutRoutingContract(STRUCT_SPLITTER);
        render(<PayoutRoutingPanel currency={TOKEN} />);
        fireEvent.change(await screen.findByTestId("payout-routing-recipient-0"), { target: { value: RECIPIENT } });
        fireEvent.change(screen.getByTestId("payout-routing-amount-0"), { target: { value: "1.5" } });
        await screen.findByTestId("payout-routing-gas-cost-figure");
        expect(estimated.at(-1)).toMatchObject({
            address: STRUCT_SPLITTER,
            functionName: "splitPayments",
            args: [[{ to: RECIPIENT, amount: 1_500_000n }], TOKEN],
        });
        expect(screen.getByTestId("payout-routing-execute")).toBeEnabled();
    });

    it("offers no split for a contract no reader answers", async () => {
        writePayoutRoutingContract(SILENT);
        render(<PayoutRoutingPanel currency={TOKEN} />);
        expect(await screen.findByTestId("payout-routing-no-interface")).toBeInTheDocument();
        expect(screen.queryByTestId("payout-routing-recipient-0")).toBeNull();
        expect(screen.queryByTestId("payout-routing-execute")).toBeNull();
        expect(estimated).toEqual([]);
    });
});
