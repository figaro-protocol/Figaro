/**
 * ViewAssemblyClient — only a registration whose stake is read surfaces. A
 * failed `bindings` read of the list of keys says that the network could not
 * be read and shows nothing of the process design, so the page never
 * offers "Reclaim stake" on a live-stake assumption built from the event's
 * registeredBy; a read binding offers the author the reclaim.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import { HASH, SLUG, publishedBy } from "../support/designerViewPage";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { keccak256, stringToBytes } from "viem";
import { ERROR_TEXT, flush } from "../support/readStates";
import { FAILED, PENDING, present } from "@/lib/shared/networkRead";

const AUTHOR = ANVIL_ACCOUNTS[1];

const mocks = vi.hoisted(() => ({ readContract: vi.fn(), connected: true, withdraw: vi.fn() }));
const CLIENT = { chain: { id: 31337 }, readContract: (...a: unknown[]) => mocks.readContract(...a) };

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => mocks.connected ? AUTHOR : undefined, client: () => CLIENT }));
// The one registry reader answers with the registration the slug derives from.
const PUBLISHED = vi.hoisted(() => ({ value: null as unknown }));
// The withdraw gate this page reads; a case may set it to a read that failed.
const GATE = vi.hoisted(() => ({ value: { status: "present", value: { canWithdraw: true, inFlightCount: 0, unverifiedCount: 0 } } as unknown }));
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
vi.mock("@/components/runtime/TopologyCanvas", () => ({ TopologyCanvas: () => null }));

PUBLISHED.value = publishedBy(AUTHOR);

import { ViewAssemblyClient } from "@/app/(tools)/processes/designer/view/ViewAssemblyClient";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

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

// The registry's scan of the published process designs is the read the slug
// resolves through: each of its states is the whole page.
describe("ViewAssemblyClient — the scan of the published process designs", () => {
    const scan = (read: unknown) => ({ read, refetch: () => undefined });
    afterEach(() => { PUBLISHED.value = publishedBy(AUTHOR); });

    it("the scan fails: the one line that says so, and no loading line, no 'not found' and no process design", async () => {
        PUBLISHED.value = scan(FAILED);
        const { container } = render(<ViewAssemblyClient slug={SLUG} />);
        await screen.findByTestId("assembly-view-read-failed");
        expect(container.textContent).toBe("The network could not be read for this process design, so nothing is shown here.");
        expect(screen.queryByTestId("assembly-view-loading")).toBeNull();
        expect(screen.queryByTestId("assembly-view-error")).toBeNull();
        expect(screen.queryByTestId("view-fork-button")).toBeNull();
    });

    it("the scan is in flight: the loading line alone, and no 'not found', no line about the network and no process design", async () => {
        PUBLISHED.value = scan(PENDING);
        const { container } = render(<ViewAssemblyClient slug={SLUG} />);
        await flush();
        expect(screen.getByTestId("assembly-view-loading").textContent).toBe("Loading…");
        expect(container.textContent).toBe("Loading…");
        expect(screen.queryByTestId("assembly-view-error")).toBeNull();
        expect(screen.queryByTestId("assembly-view-read-failed")).toBeNull();
        expect(screen.queryByTestId("view-fork-button")).toBeNull();
    });

    it("the scan answers with no registration of the slug: the page says none derives it, with no loading line, no line about the network and no process design", async () => {
        PUBLISHED.value = scan(present([]));
        const { container } = render(<ViewAssemblyClient slug={SLUG} />);
        const said = await screen.findByTestId("assembly-view-error");
        expect(said.textContent).toContain("Process design not found");
        expect(said.textContent).toContain(`no on-chain registration derives the slug \u201c${SLUG}\u201d`);
        expect(container.textContent ?? "").not.toMatch(ERROR_TEXT);
        expect(screen.queryByTestId("assembly-view-loading")).toBeNull();
        expect(screen.queryByTestId("assembly-view-read-failed")).toBeNull();
        expect(screen.queryByTestId("view-fork-button")).toBeNull();
    });
});

// The stake's state and its owner come from the list of keys' own answer for
// this process design, never from the registration event's row. The row here
// says AUTHOR registered it with the stake standing; each case lets the
// binding say something else.
describe("ViewAssemblyClient — the reclaim follows the binding the list of keys answers with", () => {
    const OTHER = ANVIL_ACCOUNTS[2];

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

    // The view's reclaim is the registries' one reclaim (`ReclaimStake`): the
    // same title and the same failure line as a clause's or an agreement's row.
    it("an open reclaim says what withdrawing does: the process design leaves new compositions", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        render(<ViewAssemblyClient slug={SLUG} />);
        const button = await screen.findByTestId("view-withdraw-button");
        expect(button.title).toBe("Reclaim your registration stake. The binding stays anchored; the process design de-surfaces for new compositions.");
    });

    it("a reclaim that throws something with no message: the failure line says the reclaim failed, in a page strip", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        mocks.withdraw.mockReset().mockRejectedValue({ code: 4001 });
        render(<ViewAssemblyClient slug={SLUG} />);
        fireEvent.click(await screen.findByTestId("view-withdraw-button"));
        const line = await screen.findByTestId("withdraw-error");
        expect(line.textContent).toBe("Reclaim failed: Reclaiming the stake failed.");
        expect(line.parentElement?.className).toBe("px-6 py-3 border-b border-default bg-subtle");
        expect(screen.getByTestId("view-withdraw-button").textContent).toBe("Reclaim stake");
    });
});
