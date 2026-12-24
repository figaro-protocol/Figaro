/**
 * /orders/view shows the chain's root: its seller in the buyer's line and its
 * modality. The process model is the real derivation over a two-order
 * process whose sub-order's agreement carries no topology leaf, has not
 * loaded, or carries `[]`; only the page's hooks are mocked.
 */
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { truncateHex } from "@/lib/shared/formatHex";
import { deriveProcessModelFromRuntime } from "@/lib/semantic/deriveProcessModelFromRuntime";
import type { ProcessModel } from "@/lib/semantic/models";
import {
    BUYER, PROCESS, ROOT_MODALITY, ROOT_SELLER, SUB_ORDER_CASES, SUB_SELLER,
    agreementsFor, loadModalitySpec, rootOrder, subOrderFor, summary,
} from "../lib/twoOrderProcess";

const m = vi.hoisted(() => ({ model: null as unknown }));

// The party transfer panel reads the token and opens a write; what it shows is
// PartyTransferPanel.test.tsx's, and where it mounts OrderTimelinePartyTransfer.test.tsx's.
vi.mock("@/components/runtime/PartyTransferPanel", () => ({ PartyTransferPanel: () => null }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => "0x1111111111111111111111111111111111111111" }));
vi.mock("@/hooks/useSemanticProcessWorkspace", async () => {
    const { workspaceOf } = await import("../support/orderPage");
    return { useSemanticProcessWorkspace: () => workspaceOf(m.model) };
});

import "../support/orderPageQuiet";
import { OrderTimelineView } from "@/app/(app)/orders/_components/OrderTimelineView";

beforeAll(loadModalitySpec);
afterEach(cleanup);

describe("/orders/view names the chain's root", () => {
    for (const sub of SUB_ORDER_CASES) {
        it(`sub-order agreement ${sub}: the buyer's line names the root's seller and the root's modality`, () => {
            const model: ProcessModel = deriveProcessModelFromRuntime(summary, [subOrderFor(sub), rootOrder], agreementsFor(sub), BUYER);
            m.model = model;
            render(<OrderTimelineView processId={PROCESS} />);
            const view = screen.getByTestId("order-timeline-view");
            expect(view.textContent).toContain(`${truncateHex(ROOT_SELLER)} has your order`);
            expect(view.textContent).not.toContain(truncateHex(SUB_SELLER));
            expect(screen.getByTestId("order-modality").textContent).toContain(ROOT_MODALITY);
        });
    }
});
