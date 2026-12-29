/**
 * ViewProcessDesignClient — only a registration whose stake is read surfaces. A
 * failed `bindings` read of the list of keys says that the network could not
 * be read and shows nothing of the process design, so the page never
 * offers "Reclaim stake" on a live-stake assumption built from the event's
 * registeredBy; a read binding offers the author the reclaim.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import { AUTHOR, HASH, SLUG, publishedBy, view } from "../support/designerViewPage";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { keccak256, stringToBytes } from "viem";
import { ERROR_TEXT, flush } from "../support/readStates";
import { FAILED, PENDING, present } from "@/lib/shared/networkRead";

const mocks = vi.hoisted(() => ({ readContract: vi.fn(), connected: true }));
const CLIENT = { chain: { id: 31337 }, readContract: (...a: unknown[]) => mocks.readContract(...a) };

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => mocks.connected ? AUTHOR : undefined, client: () => CLIENT }));
// The one registry reader answers with the registration the slug derives from
// (`view.published`); a case may set the withdraw gate (`view.gate`) to a read
// that failed.
vi.mock("@/components/runtime/TopologyCanvas", () => ({ TopologyCanvas: () => null }));

import { ViewProcessDesignClient } from "@/app/(tools)/processes/designer/view/ViewProcessDesignClient";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import {
    agreementHashOf,
    processDesignHashOf,
    type ProcessDesign,
    deriveProcessDesignSlug,
} from "@figaro-protocol/sdk";
import { hydrateOrReject } from "@/lib/registries/useAgreementRegistry";

describe("ViewProcessDesignClient — a failed binding read surfaces no process design", () => {
    it("bindings read fails: the one line that says so, and no 'Reclaim stake' for the event's registeredBy", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mocks.readContract.mockRejectedValue(new Error("fetch failed: RPC unreachable"));
        const { container } = render(<ViewProcessDesignClient slug={SLUG} />);
        await waitFor(() => expect(mocks.readContract).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByTestId("process-design-view-read-failed")).toBeTruthy());
        expect(container.textContent).toBe("The network could not be read for this process design, so nothing is shown here.");
        expect(screen.queryByTestId("view-fork-button")).toBeNull();
        expect(screen.queryByTestId("view-withdraw-button")).toBeNull();
    });

    it("bindings read answers: the author is offered the reclaim", async () => {
        mocks.readContract.mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        render(<ViewProcessDesignClient slug={SLUG} />);
        expect(await screen.findByTestId("view-withdraw-button")).toBeInTheDocument();
    });

    it("no wallet, read present: the published process design's name shows, and no prompt to connect stands in for it", async () => {
        mocks.connected = false;
        try {
            mocks.readContract.mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
            const { container } = render(<ViewProcessDesignClient slug={SLUG} />);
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
describe("ViewProcessDesignClient — the scan of the published process designs", () => {
    const scan = (read: unknown) => ({ read, refetch: () => undefined });
    afterEach(() => { view.published = publishedBy(AUTHOR); });

    it("the scan fails: the one line that says so, and no loading line, no 'not found' and no process design", async () => {
        view.published = scan(FAILED);
        const { container } = render(<ViewProcessDesignClient slug={SLUG} />);
        await screen.findByTestId("process-design-view-read-failed");
        expect(container.textContent).toBe("The network could not be read for this process design, so nothing is shown here.");
        expect(screen.queryByTestId("process-design-view-loading")).toBeNull();
        expect(screen.queryByTestId("process-design-view-error")).toBeNull();
        expect(screen.queryByTestId("view-fork-button")).toBeNull();
    });

    it("the scan is in flight: the loading line alone, and no 'not found', no line about the network and no process design", async () => {
        view.published = scan(PENDING);
        const { container } = render(<ViewProcessDesignClient slug={SLUG} />);
        await flush();
        expect(screen.getByTestId("process-design-view-loading").textContent).toBe("Loading…");
        expect(container.textContent).toBe("Loading…");
        expect(screen.queryByTestId("process-design-view-error")).toBeNull();
        expect(screen.queryByTestId("process-design-view-read-failed")).toBeNull();
        expect(screen.queryByTestId("view-fork-button")).toBeNull();
    });

    it("the scan answers with no registration of the slug: the page says none derives it, with no loading line, no line about the network and no process design", async () => {
        view.published = scan(present([]));
        const { container } = render(<ViewProcessDesignClient slug={SLUG} />);
        const said = await screen.findByTestId("process-design-view-error");
        expect(said.textContent).toContain("Process design not found");
        expect(said.textContent).toContain(`no on-chain registration derives the slug \u201c${SLUG}\u201d`);
        expect(container.textContent ?? "").not.toMatch(ERROR_TEXT);
        expect(screen.queryByTestId("process-design-view-loading")).toBeNull();
        expect(screen.queryByTestId("process-design-view-read-failed")).toBeNull();
        expect(screen.queryByTestId("view-fork-button")).toBeNull();
    });
});

// A registered design that composes one clause key for the whole design and
// in an agreement is refused by the SDK (`ProcessDesignRefusedError`). The
// real `hydrateOrReject` reads it here; the page says the design is refused
// and why, and does not say the network could not be read.
describe("ViewProcessDesignClient — a process design the SDK refuses", () => {
    const TWICE = `0x${"0a".repeat(32)}` as const;
    const registered = { clauses: { [TWICE]: {} } };
    const design: ProcessDesign = {
        processDesignClauses: { [TWICE]: {} },
        agreements: [{ id: "agreement-0", agreementHash: agreementHashOf(registered), clauses: {}, follows: [] }],
    };
    const REFUSED = processDesignHashOf(design);
    afterEach(() => {
        view.published = publishedBy(AUTHOR);
        view.hydrate = null;
    });

    it("says the design is refused and the SDK's reason, shows nothing of the design, and never the line of a failed read", async () => {
        view.published = publishedBy(AUTHOR, REFUSED);
        view.hydrate = () => hydrateOrReject(design, async () => registered);
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        const { container } = render(<ViewProcessDesignClient slug={deriveProcessDesignSlug(REFUSED)} />);
        const line = await screen.findByTestId("process-design-view-refused");
        expect(line.textContent).toBe(
            `The process design ${REFUSED} is refused: clause ${TWICE} is composed for the whole process design and also in agreement agreement-0 (${design.agreements[0].agreementHash}): a clause key stands at one level only. `
            + "Reading it again changes nothing, and no order is placed or signed under it.",
        );
        expect(container.textContent).toBe(line.textContent);
        expect(screen.queryByTestId("process-design-view-read-failed")).toBeNull();
        expect(screen.queryByTestId("process-design-view-loading")).toBeNull();
        expect(screen.queryByTestId("view-fork-button")).toBeNull();
        expect(screen.queryByTestId("view-withdraw-button")).toBeNull();
    });
});

// The stake's state and its owner come from the list of keys' own answer for
// this process design, never from the registration event's row. The row here
// says AUTHOR registered it with the stake standing; each case lets the
// binding say something else.
describe("ViewProcessDesignClient — the reclaim follows the binding the list of keys answers with", () => {
    const OTHER = ANVIL_ACCOUNTS[2];

    it("asks the list of keys for this process design under the process design kind", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        render(<ViewProcessDesignClient slug={SLUG} />);
        await screen.findByTestId("view-withdraw-button");
        expect(mocks.readContract.mock.calls.map(([call]) => ({ address: call.address, functionName: call.functionName, args: call.args }))).toEqual([{
            address: "0x3333333333333333333333333333333333333333",
            functionName: "bindings",
            args: [keccak256(stringToBytes("figaro:process-design")), HASH],
        }]);
    });

    it("a stake the binding says is withdrawn: the reclaim is closed and sends nothing", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, true, "ipfs://a"]);
        view.withdraw.mockReset();
        render(<ViewProcessDesignClient slug={SLUG} />);
        const button = await screen.findByTestId("view-withdraw-button");
        expect(button.textContent).toBe("Stake reclaimed");
        expect(button).toBeDisabled();
        fireEvent.click(button);
        expect(view.withdraw).not.toHaveBeenCalled();
    });

    it("a binding whose designer of record is another wallet: no reclaim for the wallet the event names", async () => {
        mocks.readContract.mockReset().mockResolvedValue([OTHER, 1n, false, "ipfs://a"]);
        render(<ViewProcessDesignClient slug={SLUG} />);
        await screen.findByTestId("view-fork-button");
        expect(screen.queryByTestId("view-withdraw-button")).toBeNull();
    });

    it("a withdraw gate that could not be read: no reclaim is offered, while the process design still shows", async () => {
        const before = view.gate;
        view.gate = { status: "failed" };
        try {
            mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
            render(<ViewProcessDesignClient slug={SLUG} />);
            await screen.findByTestId("view-fork-button");
            expect(screen.queryByTestId("view-withdraw-button")).toBeNull();
        } finally {
            view.gate = before;
        }
    });

    it("a standing stake: the click requests the withdrawal of this process design's hash, and the stake then reads as locked for the wait", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        view.withdraw.mockReset().mockResolvedValue(undefined);
        view.claim.mockReset();
        const before = view.release;
        view.release = { status: "present", value: { releaseAt: 1_800_000_000n, due: false } };
        try {
            render(<ViewProcessDesignClient slug={SLUG} />);
            const button = await screen.findByTestId("view-withdraw-button");
            expect(button.textContent).toBe("Reclaim stake");
            fireEvent.click(button);
            await waitFor(() => expect(screen.getByTestId("view-withdraw-button").textContent).toBe("Stake locked"));
            expect(view.withdraw.mock.calls).toEqual([[HASH]]);
            expect(view.claim).not.toHaveBeenCalled();
            expect(screen.getByTestId("view-withdraw-button")).toBeDisabled();
        } finally {
            view.release = before;
        }
    });

    it("a requested stake past its wait: the click claims it and sends no second request", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, true, "ipfs://a"]);
        view.withdraw.mockReset();
        view.claim.mockReset().mockResolvedValue(undefined);
        const before = view.release;
        view.release = { status: "present", value: { releaseAt: 1_800_000_000n, due: true } };
        try {
            render(<ViewProcessDesignClient slug={SLUG} />);
            const button = await screen.findByTestId("view-withdraw-button");
            expect(button.textContent).toBe("Claim stake");
            fireEvent.click(button);
            await waitFor(() => expect(view.claim).toHaveBeenCalledTimes(1));
            expect(view.withdraw).not.toHaveBeenCalled();
        } finally {
            view.release = before;
        }
    });

    // The view's reclaim is the registries' one reclaim (`ReclaimStake`): the
    // same title and the same failure line as a clause's or an agreement's row.
    it("an open reclaim says what withdrawing does: the process design leaves new compositions", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        render(<ViewProcessDesignClient slug={SLUG} />);
        const button = await screen.findByTestId("view-withdraw-button");
        expect(button.title).toBe("Withdraw this process design and ask for your registration stake back. The binding stays anchored and the process design de-surfaces for new compositions at once; the stake is paid to you in a second step, after the withdrawal cooldown.");
    });

    it("a reclaim that throws something with no message: the failure line says the reclaim failed, in a page strip", async () => {
        mocks.readContract.mockReset().mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        view.withdraw.mockReset().mockRejectedValue({ code: 4001 });
        render(<ViewProcessDesignClient slug={SLUG} />);
        fireEvent.click(await screen.findByTestId("view-withdraw-button"));
        const line = await screen.findByTestId("withdraw-error");
        expect(line.textContent).toBe("Reclaim failed: Reclaiming the stake failed.");
        expect(line.parentElement?.className).toBe("px-6 py-3 border-b border-default bg-subtle");
        expect(screen.getByTestId("view-withdraw-button").textContent).toBe("Reclaim stake");
    });
});
