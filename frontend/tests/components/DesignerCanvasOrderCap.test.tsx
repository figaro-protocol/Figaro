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
import "../support/clauseSpecsLoaded";
import "../support/designerCanvasPage";
import "../support/designerCanvasNoSurfaces";
import { addOrderUnderRoot, canvasProps, mountCanvas } from "../support/designerCanvasKept";
import { cleanup, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
    gasLimit: 0n,
    client: null as unknown,
}));
h.client = { chain: { id: 31337 }, getBlock: async () => ({ gasLimit: h.gasLimit }) };

vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/processes/designer/new"));
// One client for every render, as wagmi's hook keeps it.
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => h.client }));
vi.mock("@/lib/registries/useAgreementRegistry", async () => (await import("../support/designerRegistriesMock")).noRegisteredAgreementsMock());

import { NewProcessDesignClient } from "@/app/(tools)/processes/designer/new/NewProcessDesignClient";

async function mountAt(gasLimit: bigint) {
    h.gasLimit = gasLimit;
    await mountCanvas(<NewProcessDesignClient />);
    return screen.findByTestId("designer-node-capacity");
}

describe("DesignerCanvas — the order cap is the SDK's, from the block gas limit", () => {
    beforeEach(() => {
        cleanup();
        localStorage.clear();
    });

    it("a block gas limit that resolves two orders: the second is added, the third is refused and said so", async () => {
        const line = await mountAt(450_000n);
        expect(line.textContent).toBe("1 / 2 orders");
        await addOrderUnderRoot();
        // This block lands one commit of 383,000 gas, so two orders take two blocks to commit.
        await waitFor(() => expect(screen.getByTestId("designer-node-capacity").textContent).toBe("2 / 2 orders · ~2 blocks to commit"));
        await addOrderUnderRoot();
        expect(canvasProps().orders).toHaveLength(2);
        expect(screen.getByTestId("designer-node-capacity").textContent).toBe("2 / 2 orders · ~2 blocks to commit");
        expect(document.body.textContent).toContain("2 orders is the most the SDK plans to fit in one atomic resolveProcess on this chain");
    });

    it("a block gas limit that resolves one order: the count line says one, and no second order is added", async () => {
        const line = await mountAt(315_000n);
        expect(line.textContent).toBe("1 / 1 orders");
        await addOrderUnderRoot();
        expect(canvasProps().orders).toHaveLength(1);
        // The notice names the cap as the SDK's own estimate, not a chain limit.
        const notice = screen.getByTestId("designer-merge-notice").textContent;
        expect(notice).toBe(
            "1 orders is the most the SDK plans to fit in one atomic resolveProcess on this chain "
            + "(its own estimate, not a limit the chain enforces). Remove a node to add another, or compose multiple processes.",
        );
        expect(notice).not.toMatch(/this chain resolves at most/);
    });
});
