/**
 * ViewAssemblyClient — opening an assembly to read it never touches the
 * designer's drafts. A published assembly opened at
 * /processes/designer/view?slug=<slug> renders from the chain, and a local
 * draft opened there for review renders from its named draft; neither writes
 * any autosave of the canvas or any named draft, byte for byte.
 *
 * The harness is the one `ViewAssemblyClientFailedRead.test.tsx` uses.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import { SLUG, publishedBy } from "../support/designerViewPage";
import { render, screen, waitFor } from "@testing-library/react";
import { designerStorage } from "../support/browserState";

const DESIGNER = ANVIL_ACCOUNTS[1];

const mocks = vi.hoisted(() => ({ readContract: vi.fn() }));
const CLIENT = { chain: { id: 31337 }, readContract: (...a: unknown[]) => mocks.readContract(...a) };

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => DESIGNER, client: () => CLIENT }));
const PUBLISHED = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/registries/useProcessRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useProcessRegistry")>()),
    usePublishedAssemblies: () => PUBLISHED.value,
    fetchHydratedAssembly: async () => ({ assembly: { name: "Point of sale", agreements: [] }, agreements: {} }),
}));
vi.mock("@/lib/registries/useWithdrawStake", () => ({ useWithdrawAssembly: () => ({ withdraw: vi.fn() }) }));
vi.mock("@/lib/registries/withdrawGate", async (importOriginal) =>
    (await import("../support/designerRegistriesMock")).openWithdrawGate(await importOriginal<typeof import("@/lib/registries/withdrawGate")>()));
vi.mock("@/components/runtime/TopologyCanvas", () => ({
    TopologyCanvas: ({ orders }: { orders: unknown[] }) => <div data-testid="view-canvas" data-orders={orders.length} />,
}));

PUBLISHED.value = publishedBy(DESIGNER);

import { ViewAssemblyClient } from "@/app/(tools)/processes/designer/view/ViewAssemblyClient";
import {
    saveAutosave,
    saveNamedDraft,
    type DesignSnapshot,
} from "@/lib/designer/syntheticDesignStore";
import {
    createSyntheticRootOrder,
    createSyntheticSubOrder,
    startSyntheticSession,
} from "@/lib/designer/syntheticProcess";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

/** A draft as the canvas writes it: orders from the canvas's own builders. */
function draft(slug: string, name: string): DesignSnapshot {
    const session = startSyntheticSession();
    const root = createSyntheticRootOrder(session);
    const sub = createSyntheticSubOrder(session, root.order);
    return {
        slug,
        name,
        processId: session.processId,
        nextOrderIndex: session.nextOrderIndex,
        nextSellerIndex: session.nextSellerIndex,
        orders: [root.order, sub.order],
        clausesByOrderId: { [sub.order.orderHash]: { [`0x${"a1".repeat(32)}`]: { note: "unsaved" } } },
        processClauses: { [`0x${"c3".repeat(32)}`]: { forum: "kleros" } },
        createdAt: 1,
        updatedAt: 1,
    };
}

beforeEach(() => {
    window.localStorage.clear();
    // Unsaved work on the new design and on a saved draft, and the saved draft.
    saveAutosave(null, draft("", "Unsaved work"));
    saveAutosave("asm-draft-0000beef", draft("asm-draft-0000beef", "Unsaved edit"));
    saveNamedDraft(draft("asm-draft-0000beef", "Saved draft"));
});

describe("ViewAssemblyClient — reading an assembly leaves the drafts as they were", () => {
    it("a published assembly opened for viewing writes no draft and no autosave", async () => {
        mocks.readContract.mockResolvedValue([DESIGNER, 1n, false, "ipfs://a"]);
        const before = designerStorage();
        expect(Object.keys(before).sort()).toEqual([
            "figaro:designer:autosave:drafts:asm-draft-0000beef",
            "figaro:designer:autosave:new",
            "figaro:designer:drafts",
            "figaro:designer:drafts:asm-draft-0000beef",
        ]);
        render(<ViewAssemblyClient slug={SLUG} />);
        // The page has resolved the published assembly and read its binding.
        await screen.findByTestId("view-withdraw-button");
        expect(designerStorage()).toEqual(before);
    });

    it("a saved draft opened for review writes no draft and no autosave", async () => {
        const before = designerStorage();
        render(<ViewAssemblyClient slug="asm-draft-0000beef" />);
        await waitFor(() => expect(screen.getByTestId("view-canvas").getAttribute("data-orders")).toBe("2"));
        expect(designerStorage()).toEqual(before);
    });
});
