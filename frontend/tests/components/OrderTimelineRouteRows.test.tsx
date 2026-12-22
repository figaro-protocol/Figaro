/**
 * /orders/view shows the rows of the route that made the process, around the
 * order's own: the route's rows up to the commit before "order placed", the
 * commit and a payment after it. A process no route made shows none, and a
 * failed read says so.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { BUYER, PROCESS } from "../support/orderPage";

const m = vi.hoisted(() => ({ routeRead: null as unknown }));

vi.mock("@/components/runtime/PartyTransferPanel", () => ({ PartyTransferPanel: () => null }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => "0x00000000000000000000000000000000000000b1" }));
vi.mock("@/hooks/useSemanticProcessWorkspace", async () => {
    const { workspaceOf: of, oneOrderProcess: one, TOKEN: token } = await import("../support/orderPage");
    return { useSemanticProcessWorkspace: () => of(one({ state: "Active", currency: token })) };
});
vi.mock("@/hooks/useProcessResolveCapacity", () => ({ default: () => null }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: { status: "present", value: [] } }) }));
vi.mock("@/components/runtime/OrderInteractionSurfaces", () => ({ OrderInteractionSurfaces: () => null }));
vi.mock("@/components/runtime/CapabilityRail", () => ({ CapabilityRail: () => null }));
vi.mock("@/components/runtime/StageAttestationComparison", () => ({ StageAttestationComparison: () => null }));
vi.mock("@/hooks/useProcessRouteEvents", () => ({ useProcessRouteEvents: () => m.routeRead }));

import { OrderTimelineView } from "@/app/(app)/orders/_components/OrderTimelineView";

const ROUTE = "0x4444444444444444444444444444444444444444";
const row = (eventName: string, label: string, blockNumber: bigint, details: Record<string, string> = {}) => ({
    label, blockNumber, timestamp: 0, iso: "", txHash: "0x", orderHash: "", eventName, universe: "direct",
    emitter: { contract: "RouteDeposits", address: ROUTE }, details,
});
const present = (events: unknown[]) => ({ status: "present", value: { events, routes: [], missing: [] } });

afterEach(cleanup);

describe("/orders/view shows the route's rows", () => {
    it("puts the route's rows up to the commit before the order, the commit and a payment after", () => {
        m.routeRead = present([
            row("RouteCreated", "Route created", 1n, { legs: "2" }),
            row("HandedIn", "Order handed in to the route", 6n, { party: BUYER }),
            row("ProcessCommitted", "Process committed by the route", 9n),
            row("Paid", "Paid by the route", 9n, { amount: "110" }),
        ]);
        render(<OrderTimelineView processId={PROCESS} />);
        const ids = [...screen.getByTestId("order-timeline").children].map((li) => li.getAttribute("data-testid"));
        expect(ids).toEqual([
            "timeline-route-RouteCreated", "timeline-route-HandedIn", "timeline-placed",
            "timeline-route-ProcessCommitted", "timeline-route-Paid",
        ]);
        const created = screen.getByTestId("timeline-route-RouteCreated");
        expect(created.textContent).toContain("Route created");
        expect(created.textContent).toContain("RouteDeposits");
        expect(created.textContent).toContain("block 1");
        expect(created.textContent).toContain("legs 2");
        expect(created.textContent).toContain("composition-derived");
        expect(screen.getByTestId("timeline-route-Paid").textContent).toContain("amount 110");
    });

    it("shows no route row for a process no route made", () => {
        m.routeRead = present([]);
        render(<OrderTimelineView processId={PROCESS} />);
        expect([...screen.getByTestId("order-timeline").children].map((li) => li.getAttribute("data-testid"))).toEqual(["timeline-placed"]);
        expect(screen.queryByTestId("order-timeline-route-unread")).toBeNull();
    });

    it("says so when the route's events could not be read", () => {
        m.routeRead = { status: "failed" };
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("order-timeline-route-unread").textContent).toContain("could not be read");
        expect(screen.getByTestId("timeline-placed")).toBeTruthy();
    });
});
