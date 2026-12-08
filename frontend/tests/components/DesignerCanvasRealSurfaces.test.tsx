/**
 * DesignerCanvas — what the designer ticks in the real drawer and the real
 * terms panel is what the canvas keeps.
 *
 * The join under test: the real `AgreementDrawer`'s and the real
 * `AssemblyTermsPanel`'s checkboxes → their handlers' arguments → the real
 * `DesignerCanvas` state → the autosave in localStorage. Neither surface is
 * doubled. The topology canvas is a prop capture, used only to select an
 * order as a click on a node does; the clause rows are the primed specs.
 *
 * What differs in a design differs here: two orders, one clause of agreement
 * scope ticked on the second order alone, and one clause of process-design
 * scope ticked for the whole design.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Order } from "@/lib/core/store";

type Canvas = {
    orders: Order[];
    clauseValuesByOrderId: Record<string, Record<string, Record<string, unknown>>>;
    onAddSubOrder: (id: string) => void;
    onSelectNode: (id: string | null) => void;
};
const h = vi.hoisted(() => ({ canvas: null as unknown }));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: () => undefined, replace: () => undefined, prefetch: () => undefined }),
    useSearchParams: () => new URLSearchParams(),
    usePathname: () => "/processes/designer/new",
}));
vi.mock("wagmi", () => ({
    useChainId: () => 31337,
    usePublicClient: () => undefined,
    useAccount: () => ({ address: undefined, isConnected: false }),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, failed: false, version: 1, errors: [] }) }));
vi.mock("@/lib/registries/useAgreementRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useAgreementRegistry")>()),
    usePublishedAgreements: () => ({ read: { status: "present", value: [] }, refetch: async () => undefined }),
    fetchRegisteredAgreement: async () => undefined,
    warmRegisteredAgreement: () => undefined,
}));
vi.mock("@/lib/registries/useClauseRegistry", async (importOriginal) => {
    const { listKnownClauses } = await import("@/lib/shared/clauseSpecSource");
    const read = { status: "present", value: [] as unknown[] };
    return {
        ...(await importOriginal<typeof import("@/lib/registries/useClauseRegistry")>()),
        // One stable read, holding every primed clause as a live row.
        useAllRegisteredClauses: () => {
            if (read.value.length === 0) {
                read.value = listKnownClauses().map((c) => ({ clauseKey: c.clauseKey, contentURI: "ipfs://spec", stakeWithdrawn: false }));
            }
            return { read };
        },
    };
});
vi.mock("@/components/runtime/TopologyCanvas", () => ({
    TopologyCanvas: (props: Canvas) => {
        h.canvas = props;
        return <div data-testid="topology-canvas" data-orders={props.orders.length} />;
    },
}));
vi.mock("@/app/(tools)/processes/designer/_components/CompositionAssist", () => ({ CompositionAssist: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AssemblyIdentity", () => ({ AssemblyIdentity: () => null }));
vi.mock("@/lib/designer/publishAssembly", () => ({ useRegisterDesignedAgreement: () => ({ registerDesignedAgreement: vi.fn(), isPending: false }) }));

import { NewAssemblyClient } from "@/app/(tools)/processes/designer/new/NewAssemblyClient";
import { loadAutosave } from "@/lib/designer/syntheticDesignStore";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";

const canvas = () => h.canvas as Canvas;

describe("DesignerCanvas — the real drawer and the real terms panel write the design", () => {
    beforeAll(async () => {
        await primeClauseSpecs(["figaro-commerce", "figaro-schedule", "figaro-applicable-law"]);
    });

    beforeEach(() => {
        cleanup();
        localStorage.clear();
        h.canvas = null;
    });

    async function mountWithTwoOrders() {
        render(<NewAssemblyClient />);
        await screen.findByTestId("topology-canvas");
        await act(async () => {});
        const root = canvas().orders[0].orderHash;
        await act(async () => { canvas().onAddSubOrder(root); });
        const second = canvas().orders[1].orderHash;
        return { root, second };
    }

    it("a clause ticked in the drawer lands on the selected order alone, in the canvas and in the autosave", async () => {
        const { root, second } = await mountWithTwoOrders();
        await act(async () => { canvas().onSelectNode(second); });
        fireEvent.click(await screen.findByTestId("drawer-tab-registry"));
        const schedule = keyOf("figaro-schedule");
        await act(async () => { fireEvent.click(screen.getByTestId(`drawer-registry-clause-${schedule}`)); });

        expect(Object.keys(canvas().clauseValuesByOrderId[second] ?? {})).toEqual([schedule]);
        expect(Object.keys(canvas().clauseValuesByOrderId[root] ?? {})).not.toContain(schedule);
        expect((screen.getByTestId(`drawer-registry-clause-${schedule}`) as HTMLInputElement).checked).toBe(true);
        const saved = loadAutosave(null);
        expect(Object.keys(saved?.clausesByOrderId?.[second] ?? {})).toEqual([schedule]);
        expect(saved?.assemblyClauses ?? {}).toEqual({});

        // Unticking takes it out again, by the same key.
        await act(async () => { fireEvent.click(screen.getByTestId(`drawer-registry-clause-${schedule}`)); });
        expect(Object.keys(canvas().clauseValuesByOrderId[second] ?? {})).toEqual([]);
        expect(Object.keys(loadAutosave(null)?.clausesByOrderId?.[second] ?? {})).toEqual([]);
    });

    it("a term ticked in the terms panel lands on the whole design, and on no order", async () => {
        const { root, second } = await mountWithTwoOrders();
        const law = keyOf("figaro-applicable-law");
        await act(async () => { fireEvent.click(await screen.findByTestId(`assembly-terms-clause-${law}`)); });

        expect((screen.getByTestId(`assembly-terms-clause-${law}`) as HTMLInputElement).checked).toBe(true);
        const saved = loadAutosave(null);
        expect(Object.keys(saved?.assemblyClauses ?? {})).toEqual([law]);
        for (const id of [root, second]) expect(Object.keys(saved?.clausesByOrderId?.[id] ?? {})).not.toContain(law);
    });
});
