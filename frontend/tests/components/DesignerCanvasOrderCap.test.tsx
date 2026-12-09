/**
 * DesignerCanvas — the SDK's order cap, read from the chain's block gas
 * limit, bounds the orders the canvas lets a designer add.
 *
 * The join under test: the node's block gas limit → the real SDK ceilings
 * (`maxOrdersResolvablePerProcess`, through `lib/shared/chainGasCeilings`)
 * → the real `DesignerCanvas`'s count line and its refusal to add an order.
 * The ceilings are not doubled: the one stand-in is the node's `getBlock`.
 *
 * Two gas limits that give two different caps are run, so a cap written
 * into the canvas, or one read from another source, fails one of them.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { Order } from "@/lib/core/store";

type Canvas = { orders: Order[]; onAddSubOrder: (id: string) => void };
const h = vi.hoisted(() => ({
    canvas: null as unknown,
    gasLimit: 0n,
    client: null as unknown,
}));
h.client = { chain: { id: 31337 }, getBlock: async () => ({ gasLimit: h.gasLimit }) };

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: () => undefined, replace: () => undefined, prefetch: () => undefined }),
    useSearchParams: () => new URLSearchParams(),
    usePathname: () => "/processes/designer/new",
}));
vi.mock("wagmi", () => ({
    useChainId: () => 31337,
    // One client for every render, as wagmi's hook keeps it.
    usePublicClient: () => h.client,
    useAccount: () => ({ address: undefined, isConnected: false }),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, failed: false, version: 1 }) }));
vi.mock("@/lib/registries/useAgreementRegistry", () => ({
    fetchRegisteredAgreement: async () => undefined,
    warmRegisteredAgreement: () => undefined,
    getRegisteredAgreement: () => undefined,
    useRegisteredAgreementsVersion: () => 0,
}));
vi.mock("@/components/runtime/TopologyCanvas", () => ({
    TopologyCanvas: (props: Canvas) => {
        h.canvas = props;
        return <div data-testid="topology-canvas" data-orders={props.orders.length} />;
    },
}));
vi.mock("@/app/(tools)/processes/designer/_components/AgreementDrawer", () => ({ AgreementDrawer: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AssemblyTermsPanel", () => ({ AssemblyTermsPanel: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/CompositionAssist", () => ({ CompositionAssist: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AssemblyIdentity", () => ({ AssemblyIdentity: () => null }));
vi.mock("@/lib/designer/publishAssembly", () => ({ useRegisterDesignedAgreement: () => ({ registerDesignedAgreement: vi.fn(), isPending: false }) }));

import { NewAssemblyClient } from "@/app/(tools)/processes/designer/new/NewAssemblyClient";

const canvas = () => h.canvas as Canvas;

async function mountAt(gasLimit: bigint) {
    h.gasLimit = gasLimit;
    render(<NewAssemblyClient />);
    await screen.findByTestId("topology-canvas");
    return screen.findByTestId("designer-node-capacity");
}

async function addOrder() {
    const root = canvas().orders[0].orderHash;
    await act(async () => { canvas().onAddSubOrder(root); });
}

describe("DesignerCanvas — the order cap is the SDK's, from the block gas limit", () => {
    beforeEach(() => {
        cleanup();
        localStorage.clear();
        h.canvas = null;
    });

    it("a block gas limit that resolves two orders: the second is added, the third is refused and said so", async () => {
        const line = await mountAt(450_000n);
        expect(line.textContent).toBe("1 / 2 orders");
        await addOrder();
        // This block lands one commit of 383,000 gas, so two orders take two blocks to commit.
        await waitFor(() => expect(screen.getByTestId("designer-node-capacity").textContent).toBe("2 / 2 orders · ~2 blocks to commit"));
        await addOrder();
        expect(canvas().orders).toHaveLength(2);
        expect(screen.getByTestId("designer-node-capacity").textContent).toBe("2 / 2 orders · ~2 blocks to commit");
        expect(document.body.textContent).toContain("2 orders is the most the SDK plans to fit in one atomic resolveProcess on this chain");
    });

    it("a block gas limit that resolves one order: the count line says one, and no second order is added", async () => {
        const line = await mountAt(315_000n);
        expect(line.textContent).toBe("1 / 1 orders");
        await addOrder();
        expect(canvas().orders).toHaveLength(1);
        expect(document.body.textContent).toContain("1 orders is the most the SDK plans to fit");
    });
});
