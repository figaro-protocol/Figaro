/**
 * CheckoutView — the seller's binding names an item in a co-seller's own
 * catalog, and that catalog no longer offers it. The buyer's breakdown row
 * says so, and shows no payment for the order: the checkout walk refuses it
 * rather than commit a payment of zero.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { CO_SELLER, DENOM, SELLER, subOrderPlan } from "../support/checkoutPageMock";

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/lib/registries/useRegisteredCatalogs", async () => {
    const { catalogsMock, kitchen, courier } = await import("../support/checkoutPageMock");
    // The named item, "ride-long", is gone; another item is offered.
    return catalogsMock(kitchen(), courier(() => [{ id: "ride-short", name: "Short ride", price: "2", available: true }]));
});
vi.mock("@/lib/registries/useMemberBoundAssemblies", async () => (await import("../support/checkoutPageMock")).twoOrderDesignMock());
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => DENOM,
    agreementClauses: () => ({}),
    // The plan the seller's binding yields: the courier's sub-order, with the
    // item the seller named for the courier.
    planSubOrderSellers: () => subOrderPlan(CO_SELLER, "ride-long"),
}));
vi.mock("@/lib/checkout", async () => (await import("../support/checkoutPageMock")).checkoutMock());
vi.mock("@/lib/checkout/cartStore", async () => (await import("../support/checkoutPageMock")).cartMock());
vi.mock("@/lib/checkout/dispatchRace", () => ({ useDispatchRace: () => ({ result: null }), postToAgentEndpoint: vi.fn() }));
vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false, allowanceKnown: true }) }));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ runWithApproval: vi.fn() }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: undefined }) }));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "pending" }, refetch: () => {} }) }));
vi.mock("@/components/runtime/DispatchRacePanel", () => ({ DispatchRacePanel: () => null }));
vi.mock("@/app/(app)/s/checkout/_components/SwapFundingPanel", () => ({ SwapFundingPanel: () => null }));

import "../support/checkoutPageQuiet";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

describe("CheckoutView — the item a seller named for a co-seller is no longer offered", () => {
    it("the courier's row says the named item is no longer offered and shows no payment", async () => {
        render(<CheckoutView sellerAddress={SELLER} />);
        const notice = await screen.findByTestId("kit-row-refusal-agreement-1");
        expect(notice.textContent).toBe(
            "The seller named an item from Courier for this order, and Courier no longer offers it. This order cannot be placed.",
        );
        // The row shows no figure: no payment of zero stands for the order.
        expect(screen.queryByTestId("kit-row-payment-agreement-1")).toBeNull();
        expect(screen.getByTestId("kit-row-payment-lead")).toBeInTheDocument();
    });
});
