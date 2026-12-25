/**
 * CheckoutView — the seller's binding names an item in a co-seller's own
 * catalog, and that catalog no longer offers it. The buyer's breakdown row
 * says so, and shows no payment for the order: the checkout walk refuses it
 * rather than commit a payment of zero.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SELLER } from "../support/parties";
import { render, screen } from "@testing-library/react";
import { SHORT_RIDE, courierCheckout, resetCourierCheckout } from "../support/checkoutPageMock";

// The plan the seller's binding yields: the courier's sub-order, with the
// item the seller named for the courier.
vi.mock("@figaro-protocol/sdk", async (importOriginal) =>
    (await import("../support/checkoutPageMock")).courierSubOrderSdkMock(await importOriginal<typeof import("@figaro-protocol/sdk")>()));
vi.mock("@/lib/checkout/cartStore", async () => (await import("../support/checkoutPageMock")).cartMock());

import "../support/checkoutPageCourier";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

beforeEach(() => {
    // The named item, "ride-long", is gone; another item is offered.
    resetCourierCheckout(SHORT_RIDE);
    courierCheckout.planItemId = "ride-long";
});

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
