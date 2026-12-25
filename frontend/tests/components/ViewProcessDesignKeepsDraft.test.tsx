/**
 * ViewProcessDesignClient — opening a process design to read it never touches the
 * designer's drafts. A published process design opened at
 * /processes/designer/view?slug=<slug> renders from the chain, and a local
 * draft opened there for review renders from its named draft; neither writes
 * any autosave of the canvas or any named draft, byte for byte.
 *
 * The harness is `support/designerViewPage.ts`, which `ViewProcessDesignClientFailedRead.test.tsx` uses too.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import { AUTHOR, SLUG } from "../support/designerViewPage";
import { render, screen, waitFor } from "@testing-library/react";
import { designerStorage } from "../support/browserState";

const mocks = vi.hoisted(() => ({ readContract: vi.fn() }));
const CLIENT = { chain: { id: 31337 }, readContract: (...a: unknown[]) => mocks.readContract(...a) };

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => AUTHOR, client: () => CLIENT }));
vi.mock("@/components/runtime/TopologyCanvas", () => ({
    TopologyCanvas: ({ orders }: { orders: unknown[] }) => <div data-testid="view-canvas" data-orders={orders.length} />,
}));

import { ViewProcessDesignClient } from "@/app/(tools)/processes/designer/view/ViewProcessDesignClient";
import {
    saveAutosave,
    saveNamedDraft,
    type DesignSnapshot,
} from "@/lib/designer/syntheticDesignStore";
import { drawCanvas, snapshotOf } from "../support/designSnapshot";

/** A draft as the canvas writes it: orders from the canvas's own builders. */
function draft(slug: string, name: string): DesignSnapshot {
    const drawn = drawCanvas();
    return snapshotOf(drawn, {
        slug,
        name,
        clausesByOrderId: { [drawn.orders[1].orderHash]: { [`0x${"a1".repeat(32)}`]: { note: "unsaved" } } },
        processDesignClauses: { [`0x${"c3".repeat(32)}`]: { forum: "kleros" } },
    });
}

beforeEach(() => {
    window.localStorage.clear();
    // Unsaved work on the new design and on a saved draft, and the saved draft.
    saveAutosave(null, draft("", "Unsaved work"));
    saveAutosave("process-design-draft-0000beef", draft("process-design-draft-0000beef", "Unsaved edit"));
    saveNamedDraft(draft("process-design-draft-0000beef", "Saved draft"));
});

describe("ViewProcessDesignClient — reading a process design leaves the drafts as they were", () => {
    it("a published process design opened for viewing writes no draft and no autosave", async () => {
        mocks.readContract.mockResolvedValue([AUTHOR, 1n, false, "ipfs://a"]);
        const before = designerStorage();
        expect(Object.keys(before).sort()).toEqual([
            "figaro:designer:autosave:drafts:process-design-draft-0000beef",
            "figaro:designer:autosave:new",
            "figaro:designer:drafts",
            "figaro:designer:drafts:process-design-draft-0000beef",
        ]);
        render(<ViewProcessDesignClient slug={SLUG} />);
        // The page has resolved the published process design and read its binding.
        await screen.findByTestId("view-withdraw-button");
        expect(designerStorage()).toEqual(before);
    });

    it("a saved draft opened for review writes no draft and no autosave", async () => {
        const before = designerStorage();
        render(<ViewProcessDesignClient slug="process-design-draft-0000beef" />);
        await waitFor(() => expect(screen.getByTestId("view-canvas").getAttribute("data-orders")).toBe("2"));
        expect(designerStorage()).toEqual(before);
    });
});
