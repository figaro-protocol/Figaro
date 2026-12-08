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
import { render, screen } from "@testing-library/react";
import { present } from "@/lib/shared/networkRead";
import type { OrderNodeModel, ProcessModel } from "@/lib/semantic/models";

const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER = "0x00000000000000000000000000000000000000a1" as const;
const TOKEN = "0x00000000000000000000000000000000000000c1" as const;
const PROCESS = `0x${"ba".repeat(32)}`;
const ORDER = `0x${"0b".repeat(32)}`;

const m = vi.hoisted(() => ({
    model: null as unknown,
    address: undefined as string | undefined,
    tokens: [] as Array<{ panel: string; currency: string }>,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => m.address }));
vi.mock("@/hooks/useSemanticProcessWorkspace", async () => {
    const { present: p } = await import("@/lib/shared/networkRead");
    return {
        useSemanticProcessWorkspace: () => ({
            processModelRead: p(m.model),
            processModel: m.model,
            processAttestations: [],
            runtimeCapabilities: [],
            executableCapabilityIds: new Set(),
            executingCapabilityId: null,
            executeCapability: async () => undefined,
            actionError: null,
            relays: { read: p({ relay: null }) },
        }),
    };
});
vi.mock("@/hooks/useProcessResolveCapacity", () => ({ default: () => null }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: present([]) }) }));
vi.mock("@/components/runtime/OrderInteractionSurfaces", () => ({ OrderInteractionSurfaces: () => null }));
vi.mock("@/components/runtime/CapabilityRail", () => ({ CapabilityRail: () => null }));
vi.mock("@/components/runtime/StageAttestationComparison", () => ({ StageAttestationComparison: () => null }));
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

import { OrderTimelineView } from "@/app/(app)/orders/_components/OrderTimelineView";

function resolvedModel(currency: `0x${string}` | undefined): ProcessModel {
    const order: OrderNodeModel = {
        orderId: ORDER,
        processId: PROCESS,
        buyer: BUYER,
        seller: SELLER,
        currency,
        payment: 7n,
        state: "Resolved",
        follows: [],
        checkoutHash: `0x${"cc".repeat(32)}`,
        capabilities: [],
        resolutionBreakdown: {
            scopeType: "order",
            scopeId: ORDER,
            // The page reads the amount alone; the source is not under test.
            settledAvailable: { label: "Settled", amount: 7n, source: {} as never },
            typedOutputs: [],
        },
    };
    return { processId: PROCESS, rootOrderId: ORDER, currency, orders: [order], capabilities: [], onBatchPath: false };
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
