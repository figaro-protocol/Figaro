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
import { render, screen } from "@testing-library/react";
import { present } from "@/lib/shared/networkRead";
import type { OrderNodeModel, ProcessModel } from "@/lib/semantic/models";

const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER = "0x00000000000000000000000000000000000000a1" as const;
const STRANGER = "0x00000000000000000000000000000000000000e7" as const;
const TOKEN = "0x00000000000000000000000000000000000000c1" as const;
const PROCESS = `0x${"ba".repeat(32)}`;
const ORDER = `0x${"0b".repeat(32)}`;

const m = vi.hoisted(() => ({
    model: null as unknown,
    address: undefined as string | undefined,
    handed: [] as Array<{ currency: string; self: string; orders: unknown[]; onBatchPath: boolean }>,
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
vi.mock("@/components/runtime/ResolutionProceedsPanel", () => ({ ResolutionProceedsPanel: () => null }));
vi.mock("@/components/runtime/PayoutRoutingPanel", () => ({ PayoutRoutingPanel: () => null }));
vi.mock("@/components/runtime/PartyTransferPanel", () => ({
    PartyTransferPanel: (props: { currency: string; self: string; orders: unknown[]; onBatchPath: boolean }) => {
        m.handed.push(props);
        return <div data-testid="party-transfer" />;
    },
}));

import { OrderTimelineView } from "@/app/(app)/orders/_components/OrderTimelineView";

function model({ state, currency, onBatchPath }: { state: "Active" | "Resolved"; currency: `0x${string}` | undefined; onBatchPath: boolean }): ProcessModel {
    const order: OrderNodeModel = {
        orderId: ORDER,
        processId: PROCESS,
        buyer: BUYER,
        seller: SELLER,
        currency,
        payment: 7n,
        state,
        follows: [],
        checkoutHash: `0x${"cc".repeat(32)}`,
        path: onBatchPath ? "batch" : "direct",
        capabilities: [],
    };
    return { processId: PROCESS, rootOrderId: ORDER, currency, orders: [order], capabilities: [], onBatchPath };
}

describe("/orders/view — the party transfer panel", () => {
    beforeEach(() => {
        m.handed.splice(0, m.handed.length);
    });

    it.each([["the buyer", BUYER], ["the seller", SELLER]])("%s of an open process sees it, in the process's token", (_who, wallet) => {
        m.model = model({ state: "Active", currency: TOKEN, onBatchPath: false });
        m.address = wallet;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("party-transfer")).toBeTruthy();
        expect(m.handed.at(-1)).toMatchObject({ currency: TOKEN, self: wallet, onBatchPath: false });
        expect(m.handed.at(-1)!.orders).toHaveLength(1);
    });

    it("a party of an open batched process is handed the batch path", () => {
        m.model = model({ state: "Active", currency: TOKEN, onBatchPath: true });
        m.address = SELLER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(m.handed.at(-1)).toMatchObject({ onBatchPath: true });
    });

    it("a wallet that is neither party sees none", () => {
        m.model = model({ state: "Active", currency: TOKEN, onBatchPath: false });
        m.address = STRANGER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("order-status-pill").textContent).toBe("Active");
        expect(screen.queryByTestId("party-transfer")).toBeNull();
    });

    it("a visitor with no wallet reads the order and sees none", () => {
        m.model = model({ state: "Active", currency: TOKEN, onBatchPath: false });
        m.address = undefined;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("order-status-pill").textContent).toBe("Active");
        expect(screen.getByTestId("order-timeline")).toBeTruthy();
        expect(screen.queryByTestId("party-transfer")).toBeNull();
    });

    it("a party of a resolved process sees none", () => {
        m.model = model({ state: "Resolved", currency: TOKEN, onBatchPath: false });
        m.address = BUYER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.getByTestId("order-status-pill").textContent).toBe("Completed");
        expect(screen.queryByTestId("party-transfer")).toBeNull();
    });

    it("a party of a process whose orders carry no token sees none", () => {
        m.model = model({ state: "Active", currency: undefined, onBatchPath: false });
        m.address = BUYER;
        render(<OrderTimelineView processId={PROCESS} />);
        expect(screen.queryByTestId("party-transfer")).toBeNull();
        expect(m.handed).toEqual([]);
    });
});
