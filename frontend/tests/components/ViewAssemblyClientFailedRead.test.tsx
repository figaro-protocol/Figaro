/**
 * ViewAssemblyClient — only a registration whose stake is read surfaces. A
 * failed `bindings` read of the list of keys says that the network could not
 * be read and shows nothing of the process design, so the page never
 * offers "Reclaim stake" on a live-stake assumption built from the event's
 * registeredBy; a read binding offers the author the reclaim.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { keccak256, stringToBytes } from "viem";
import { deriveProcessDesignSlug } from "@/lib/shared/assembly";

const AUTHOR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const HASH = `0x${"ab".repeat(32)}` as const;
const SLUG = deriveProcessDesignSlug(HASH);

const mocks = vi.hoisted(() => ({ readContract: vi.fn(), connected: true, withdraw: vi.fn() }));
const CLIENT = { chain: { id: 31337 }, readContract: (...a: unknown[]) => mocks.readContract(...a) };

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => mocks.connected ? AUTHOR : undefined, client: () => CLIENT }));
// The one registry reader answers with the registration the slug derives from.
const PUBLISHED = vi.hoisted(() => ({ value: null as unknown }));
// The withdraw gate this page reads; a case may set it to a read that failed.
const GATE = vi.hoisted(() => ({ value: { status: "present", value: { canWithdraw: true, inFlightCount: 0, unverifiedCount: 0 } } as unknown }));
vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    getKeyRegistry: () => "0x3333333333333333333333333333333333333333",
}));
vi.mock("@/lib/registries/useProcessRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useProcessRegistry")>()),
    usePublishedAssemblies: () => PUBLISHED.value,
    fetchHydratedAssembly: async () => ({ assembly: { name: "Point of sale", agreements: [] }, agreements: {} }),
}));
vi.mock("@/lib/registries/useWithdrawStake", () => ({ useWithdrawAssembly: () => ({ withdraw: mocks.withdraw }) }));
vi.mock("@/lib/registries/withdrawGate", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/withdrawGate")>();
    return { ...actual, useWithdrawGate: () => ({ gate: GATE.value }) };
});
vi.mock("@/lib/designer/assemblyToDraft", () => ({ assemblyToOrders: () => [] }));
vi.mock("@/lib/designer/publishAssembly", () => ({ usePublishAssembly: () => ({ publish: vi.fn() }) }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/components/runtime/TopologyCanvas", () => ({ TopologyCanvas: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AgreementDrawer", () => ({ AgreementDrawer: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AssemblyTermsPanel", () => ({ AssemblyTermsPanel: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AssemblyIdentity", () => ({ AssemblyIdentity: () => null }));

PUBLISHED.value = {
    read: { status: "present", value: [{ slug: SLUG, processDesignHash: HASH, contentURI: "ipfs://a", registeredBy: AUTHOR, stakeWithdrawn: false }] },
    refetch: () => undefined,
};

import { ViewAssemblyClient } from "@/app/(tools)/processes/designer/view/ViewAssemblyClient";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";

describe("ViewAssemblyClient — a failed binding read surfaces no process design", () => {
    it("bindings read fails: the one line that says so, and no 'Reclaim stake' for the event's registeredBy", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mocks.readContract.mockRejectedValue(new Error("fetch failed: RPC unreachable"));
        const { container } = render(<ViewAssemblyClient slug={SLUG} />);
        await waitFor(() => expect(mocks.readContract).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByTestId("assembly-view-read-failed")).toBeTruthy());
        expect(container.textContent).toBe("The network could not be read for this process design, so nothing is shown here.");
        expect(screen.queryByTestId("view-fork-button")).toBeNull();
        expect(screen.queryByTestId("view-withdraw-button")).toBeNull();
    });

    it("bindings read answers: the author is offered the reclaim", async () => {
        mocks.readContract.mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        render(<ViewAssemblyClient slug={SLUG} />);
        expect(await screen.findByTestId("view-withdraw-button")).toBeInTheDocument();
    });

    it("no wallet, read present: the published assembly's name shows, and no prompt to connect stands in for it", async () => {
        mocks.connected = false;
        try {
            mocks.readContract.mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
            const { container } = render(<ViewAssemblyClient slug={SLUG} />);
            await screen.findByText("Point of sale", undefined, { timeout: 15_000 });
            // The reclaim is the designer's write: offered to no one without a wallet.
            expect(screen.queryByTestId("view-withdraw-button")).toBeNull();
            expect(container.textContent).not.toMatch(CONNECT_PROMPT);
        } finally {
            mocks.connected = true;
        }
    }, 30_000);
});

// The stake's state and its owner come from the list of keys' own answer for
// this process design, never from the registration event's row. The row here
// says AUTHOR registered it with the stake standing; each case lets the
// binding say something else.
describe("ViewAssemblyClient — the reclaim follows the binding the list of keys answers with", () => {
    const OTHER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;

    it("asks the list of keys for this process design under the process design kind", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        render(<ViewAssemblyClient slug={SLUG} />);
        await screen.findByTestId("view-withdraw-button");
        expect(mocks.readContract.mock.calls.map(([call]) => ({ address: call.address, functionName: call.functionName, args: call.args }))).toEqual([{
            address: "0x3333333333333333333333333333333333333333",
            functionName: "bindings",
            args: [keccak256(stringToBytes("figaro:process-design")), HASH],
        }]);
    });

    it("a stake the binding says is withdrawn: the reclaim is closed and sends nothing", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, true, "ipfs://a"]);
        mocks.withdraw.mockReset();
        render(<ViewAssemblyClient slug={SLUG} />);
        const button = await screen.findByTestId("view-withdraw-button");
        expect(button.textContent).toBe("Stake reclaimed");
        expect(button).toBeDisabled();
        fireEvent.click(button);
        expect(mocks.withdraw).not.toHaveBeenCalled();
    });

    it("a binding whose designer of record is another wallet: no reclaim for the wallet the event names", async () => {
        mocks.readContract.mockReset().mockResolvedValue([OTHER, 1n, false, "ipfs://a"]);
        render(<ViewAssemblyClient slug={SLUG} />);
        await screen.findByTestId("view-fork-button");
        expect(screen.queryByTestId("view-withdraw-button")).toBeNull();
    });

    it("a withdraw gate that could not be read: no reclaim is offered, while the process design still shows", async () => {
        const before = GATE.value;
        GATE.value = { status: "failed" };
        try {
            mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
            render(<ViewAssemblyClient slug={SLUG} />);
            await screen.findByTestId("view-fork-button");
            expect(screen.queryByTestId("view-withdraw-button")).toBeNull();
        } finally {
            GATE.value = before;
        }
    });

    it("a standing stake: the click withdraws this process design's hash, and the reclaim then reads as done", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        mocks.withdraw.mockReset().mockResolvedValue(undefined);
        render(<ViewAssemblyClient slug={SLUG} />);
        const button = await screen.findByTestId("view-withdraw-button");
        expect(button.textContent).toBe("Reclaim stake");
        fireEvent.click(button);
        await waitFor(() => expect(screen.getByTestId("view-withdraw-button").textContent).toBe("Stake reclaimed"));
        expect(mocks.withdraw.mock.calls).toEqual([[HASH]]);
        expect(screen.getByTestId("view-withdraw-button")).toBeDisabled();
    });
});
