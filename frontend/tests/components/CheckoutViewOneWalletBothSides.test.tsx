/**
 * CheckoutView — the connected buyer is also the seller of an order of the
 * checkout: the lead, a bound co-seller, or the co-seller the buyer picks.
 * The Core and the SDK admit such an order; this frontend's accept does not
 * add the seller's signature to it. So the page says so in one line, before
 * the first signature prompt (the place-order button opens it), and refuses
 * nothing: the button stays as it would be. With no wallet connected the
 * page shows only what it read.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SELLER } from "../support/parties";
import { act, render, screen } from "@testing-library/react";
import { CO_SELLER, DENOM } from "../support/checkoutPageMock";

const STRANGER = "0x00000000000000000000000000000000000000bb";

const m = vi.hoisted(() => ({
    buyer: undefined as string | undefined,
    agreements: [{ id: "agreement-0" }] as { id: string }[],
    // The co-seller each sub-order is bound to (null: the buyer picks).
    bound: [] as { nodeId: string; seller: string | null }[],
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => m.buyer }));
vi.mock("@/lib/registries/useRegisteredCatalogs", async () => (await import("../support/checkoutPageMock")).mealAndRideCatalogsMock());
vi.mock("@/lib/registries/useMemberBoundAssemblies", async () => (await import("../support/checkoutPageMock")).designMock("plain", "Plain", () => m.agreements));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => DENOM,
    processDesignHashOf: () => `0x${"00".repeat(32)}`,
    agreementClauses: () => ({}),
    planSubOrderSellers: () => m.bound.map(({ nodeId, seller }) => ({ node: { nodeId, clauses: {} }, seller, itemId: null })),
}));
vi.mock("@/lib/checkout", async () => (await import("../support/checkoutPageMock")).checkoutMock(() => m.buyer));
vi.mock("@/lib/checkout/cartStore", async () => (await import("../support/checkoutPageMock")).cartMock());
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "DNM" }) }));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "present", value: 10n ** 30n }, refetch: () => {} }) }));

import "../support/checkoutPageIdle";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

const LINE = "This frontend does not place an order whose buyer and seller are one wallet; the SDK and the Core do.";

async function renderAs(buyer: string | undefined) {
    m.buyer = buyer;
    const view = render(<CheckoutView sellerAddress={SELLER} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    return view;
}

afterEach(() => {
    m.buyer = undefined;
    m.agreements = [{ id: "agreement-0" }];
    m.bound = [];
});

describe("CheckoutView — one wallet on both sides of an order", () => {
    it("the buyer is the lead seller: the line shows, and the order can still be placed", async () => {
        await renderAs(SELLER);
        expect(screen.getByTestId("checkout-one-wallet-both-sides").textContent).toBe(LINE);
        const button = screen.getByTestId("btn-place-order");
        expect(button.textContent).toBe("Place order");
        expect(button).not.toBeDisabled();
    });

    it("the buyer is a bound co-seller of a sub-order: the line shows", async () => {
        m.agreements = [{ id: "agreement-0" }, { id: "agreement-1" }];
        m.bound = [{ nodeId: "agreement-1", seller: CO_SELLER }];
        await renderAs(CO_SELLER);
        expect(screen.getByTestId("checkout-one-wallet-both-sides").textContent).toBe(LINE);
    });

    it("the buyer sells no order of the checkout: no line", async () => {
        m.agreements = [{ id: "agreement-0" }, { id: "agreement-1" }];
        m.bound = [{ nodeId: "agreement-1", seller: CO_SELLER }];
        await renderAs(STRANGER);
        expect(screen.queryByTestId("checkout-one-wallet-both-sides")).toBeNull();
        expect(screen.getByTestId("btn-place-order").textContent).toBe("Place order");
    });

    it("no wallet connected: no line", async () => {
        await renderAs(undefined);
        expect(screen.queryByTestId("checkout-one-wallet-both-sides")).toBeNull();
    });
});
