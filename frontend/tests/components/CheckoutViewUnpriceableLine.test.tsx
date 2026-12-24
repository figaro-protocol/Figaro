/**
 * CheckoutView — a listed price the buyer cannot sign exactly refuses the
 * order before the click, in one sentence (`unpriceablePriceRefusal`): the
 * lead seller's own cart line through `listedPriceInSmallestUnit`, and a
 * sub-order's item through `resolveSubOrderPricing`'s `unpriceable-price`.
 * A missing price is refused, never read as zero, and a fraction finer than
 * the token's decimals is refused, never rounded.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SELLER } from "../support/parties";
import { render, screen } from "@testing-library/react";
import { CO_SELLER, DENOM, subOrderPlan } from "../support/checkoutPageMock";

vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => DENOM,
    agreementClauses: () => ({}),
    planSubOrderSellers: () => subOrderPlan(CO_SELLER),
}));
// The lead seller's cart line, as the cart snapshotted it from the catalog.
const CART = vi.hoisted(() => ({ items: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/checkout/cartStore", () => ({ useCartStore: () => CART }));

import { courierCheckout } from "../support/checkoutPageCourier";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

const cartLine = (price: string) => ({ sellerId: SELLER, catalogItemId: "meal", name: "Meal", price, quantity: 1 });
const sentence = (seller: string, item: string, price: string) =>
    `${seller} lists "${item}" at "${price}", which is not an amount this token can carry. This order cannot be placed.`;

beforeEach(() => {
    courierCheckout.courierItems = [{ id: "ride", name: "Ride", price: "2", available: true }];
    CART.items = [cartLine("5")];
});

describe("CheckoutView — an unpriceable listed price refuses the order before the click", () => {
    it.each([
        ["outside the grammar", "1,000"],
        ["missing, never read as zero", ""],
        ["finer than the token's 18 decimals, never rounded", "5.0000000000000000001"],
    ])("the lead seller's cart line %s: the sentence, button disabled, no total", async (_case, price) => {
        CART.items = [cartLine(price)];
        render(<CheckoutView sellerAddress={SELLER} />);
        const line = await screen.findByTestId("checkout-refusals");
        expect(line.textContent).toBe(sentence("Kitchen", "Meal", price));
        expect(screen.getByTestId("btn-place-order")).toBeDisabled();
        expect(screen.queryByTestId("cart-kit-total")).toBeNull();
        expect(screen.queryByTestId("checkout-locked-total")).toBeNull();
    });

    it("a sub-order's item outside the grammar: the same sentence, from the plan's refusal", async () => {
        courierCheckout.courierItems = [{ id: "ride", name: "Ride", price: "abc", available: true }];
        render(<CheckoutView sellerAddress={SELLER} />);
        const notice = await screen.findByTestId("kit-row-refusal-agreement-1");
        expect(notice.textContent).toBe(sentence("Courier", "Ride", "abc"));
        expect(screen.getByTestId("checkout-refusals").textContent).toBe(sentence("Courier", "Ride", "abc"));
        expect(screen.getByTestId("btn-place-order")).toBeDisabled();
    });

    it("every price exact: no refusal, the total is the listed figures' sum", async () => {
        render(<CheckoutView sellerAddress={SELLER} />);
        const total = await screen.findByTestId("cart-kit-total");
        expect(total.textContent).toMatch(/^7(\.0*)?$/);
        expect(screen.queryByTestId("checkout-refusals")).toBeNull();
        expect(screen.getByTestId("btn-place-order")).not.toBeDisabled();
    });
});
