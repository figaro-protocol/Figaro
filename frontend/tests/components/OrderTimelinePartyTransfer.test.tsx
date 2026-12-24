/**
 * /orders/view mounts the party transfer panel for a party of an open process
 * alone: the buyer and a seller of an open process see it, in the process's
 * token, with the process's orders and its path; a wallet that is neither
 * party, a visitor with no wallet, a party of a resolved process and a party
 * of a process whose orders carry no token see none. The visitor still reads
 * the order.
 *
 * The workspace hook is a stand-in returning a hand-built process model; the
 * panel is a stub that keeps what it is handed. What the panel shows is
 * `PartyTransferPanel.test.tsx`'s.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUYER, PROCESS, SELLER, TOKEN } from "../support/parties";
import { render, screen } from "@testing-library/react";

const STRANGER = "0x00000000000000000000000000000000000000e7" as const;

const m = vi.hoisted(() => ({
    model: null as unknown,
    address: undefined as string | undefined,
    handed: [] as Array<{ currency: string; self: string; orders: unknown[]; onBatchPath: boolean }>,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => m.address }));
vi.mock("@/hooks/useSemanticProcessWorkspace", async () => {
    const { workspaceOf } = await import("../support/orderPage");
    return { useSemanticProcessWorkspace: () => workspaceOf(m.model) };
});
vi.mock("@/components/runtime/RelayPanel", () => ({ RelayPanel: () => null }));
vi.mock("@/components/runtime/ResolutionProceedsPanel", () => ({ ResolutionProceedsPanel: () => null }));
vi.mock("@/components/runtime/PayoutRoutingPanel", () => ({ PayoutRoutingPanel: () => null }));
vi.mock("@/components/runtime/PartyTransferPanel", () => ({
    PartyTransferPanel: (props: { currency: string; self: string; orders: unknown[]; onBatchPath: boolean }) => {
        m.handed.push(props);
        return <div data-testid="party-transfer" />;
    },
}));

import "../support/orderPageQuiet";
import { OrderTimelineView } from "@/app/(app)/orders/_components/OrderTimelineView";
import { oneOrderProcess } from "../support/orderPage";

describe("/orders/view — the party transfer panel", () => {
    beforeEach(() => {
        m.handed.splice(0, m.handed.length);
    });

    it.each([["the buyer", BUYER], ["the seller", SELLER]])("%s of an open process sees it, in the process's token", (_who, wallet) => {
        m.model = oneOrderProcess({ state: "Active", currency: TOKEN });
        m.address = wallet;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("party-transfer")).toBeTruthy();
        expect(m.handed.at(-1)).toMatchObject({ currency: TOKEN, self: wallet, onBatchPath: false });
        expect(m.handed.at(-1)!.orders).toHaveLength(1);
    });

    it("a party of an open batched process is handed the batch path", () => {
        m.model = oneOrderProcess({ state: "Active", currency: TOKEN }, true);
        m.address = SELLER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(m.handed.at(-1)).toMatchObject({ onBatchPath: true });
    });

    it("a wallet that is neither party sees none", () => {
        m.model = oneOrderProcess({ state: "Active", currency: TOKEN });
        m.address = STRANGER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("order-status-pill").textContent).toBe("Active");
        expect(screen.queryByTestId("party-transfer")).toBeNull();
    });

    it("a visitor with no wallet reads the order and sees none", () => {
        m.model = oneOrderProcess({ state: "Active", currency: TOKEN });
        m.address = undefined;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("order-status-pill").textContent).toBe("Active");
        expect(screen.getByTestId("order-timeline")).toBeTruthy();
        expect(screen.queryByTestId("party-transfer")).toBeNull();
    });

    it("a party of a resolved process sees none", () => {
        m.model = oneOrderProcess({ state: "Resolved", currency: TOKEN });
        m.address = BUYER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("order-status-pill").textContent).toBe("Completed");
        expect(screen.queryByTestId("party-transfer")).toBeNull();
    });

    it("a party of a process whose orders carry no token sees none", () => {
        m.model = oneOrderProcess({ state: "Active", currency: undefined });
        m.address = BUYER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.queryByTestId("party-transfer")).toBeNull();
        expect(m.handed).toEqual([]);
    });
});
