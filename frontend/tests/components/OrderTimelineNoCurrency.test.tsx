/**
 * /orders/view shows the proceeds panel and the payout panel in the order's
 * own token. An order whose model carries no token (`currency` absent) shows
 * neither panel: no address stands in for the token it lacks. With the token
 * present, both panels mount, so the absence alone hides them.
 *
 * The workspace hook is a stand-in returning a hand-built resolved process
 * model; the two panels are stubs that record the token they are handed.
 * What each panel shows is its own test's.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUYER, ORDER, PROCESS, SELLER, TOKEN } from "../support/parties";
import { render, screen } from "@testing-library/react";

const m = vi.hoisted(() => ({
    model: null as unknown,
    address: undefined as string | undefined,
    tokens: [] as Array<{ panel: string; currency: string }>,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => m.address }));
vi.mock("@/hooks/useSemanticProcessWorkspace", async () => {
    const { workspaceOf } = await import("../support/orderPage");
    return { useSemanticProcessWorkspace: () => workspaceOf(m.model) };
});
vi.mock("@/components/runtime/RelayPanel", () => ({ RelayPanel: () => null }));
vi.mock("@/components/runtime/ResolutionProceedsPanel", () => ({
    ResolutionProceedsPanel: ({ currency }: { currency: string }) => {
        m.tokens.push({ panel: "proceeds", currency });
        return <div data-testid="resolution-proceeds" />;
    },
}));
vi.mock("@/components/runtime/PayoutRoutingPanel", () => ({
    PayoutRoutingPanel: ({ currency }: { currency: string }) => {
        m.tokens.push({ panel: "payout", currency });
        return <div data-testid="payout-routing" />;
    },
}));

import "../support/orderPageQuiet";
import { OrderTimelineView } from "@/app/(app)/orders/_components/OrderTimelineView";
import { oneOrderProcess } from "../support/orderPage";

function resolvedModel(currency: `0x${string}` | undefined) {
    return oneOrderProcess({
        state: "Resolved",
        currency,
        resolutionBreakdown: {
            scopeType: "order",
            scopeId: ORDER,
            // The page reads the amount alone; the source is not under test.
            settledAvailable: { label: "Settled", amount: 7n, source: {} as never },
            typedOutputs: [],
        },
    });
}

describe("/orders/view — the order's token, or no panel", () => {
    beforeEach(() => {
        m.tokens.splice(0, m.tokens.length);
    });

    it("a resolved order with no token shows the seller neither the proceeds panel nor the payout panel", () => {
        m.model = resolvedModel(undefined);
        m.address = SELLER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("order-status-pill").textContent).toBe("Completed");
        expect(screen.queryByTestId("resolution-proceeds")).toBeNull();
        expect(screen.queryByTestId("payout-routing")).toBeNull();
        expect(m.tokens).toEqual([]);
    });

    it("a resolved order with no token shows the buyer no proceeds panel", () => {
        m.model = resolvedModel(undefined);
        m.address = BUYER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("order-status-pill").textContent).toBe("Completed");
        expect(screen.queryByTestId("resolution-proceeds")).toBeNull();
    });

    it("a resolved order with its token shows the seller both panels, in that token", () => {
        m.model = resolvedModel(TOKEN);
        m.address = SELLER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("resolution-proceeds")).toBeTruthy();
        expect(screen.getByTestId("payout-routing")).toBeTruthy();
        expect(new Set(m.tokens.map((t) => t.currency))).toEqual(new Set([TOKEN]));
    });
});
