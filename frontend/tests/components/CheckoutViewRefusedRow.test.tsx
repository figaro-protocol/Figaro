/**
 * CheckoutView — a breakdown row the checkout walk would refuse (its pricing
 * carries an `issue`) refuses on the page, before the click: the place-order
 * button is disabled, a line beside it says why in the row's own words, and
 * no total and no locked-at-commit figure is shown (a sum would count the
 * refused row as zero). With every row priced, the button is enabled and the
 * total shows.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SELLER } from "../support/parties";
import { render, screen } from "@testing-library/react";

// The item the seller named for the courier, when it named one. Each test sets it.
const PLAN = vi.hoisted(() => ({ itemId: undefined as string | undefined }));
vi.mock("@figaro-protocol/sdk", async (importOriginal) =>
    (await import("../support/checkoutPageMock")).courierSubOrderSdkMock(await importOriginal<typeof import("@figaro-protocol/sdk")>(), () => PLAN.itemId));
vi.mock("@/lib/checkout/cartStore", async () => (await import("../support/checkoutPageMock")).cartMock());

import { courierCheckout } from "../support/checkoutPageCourier";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";
import { calculateBonds } from "@figaro-protocol/sdk";
import { tokenFigure } from "@/lib/shared/utils";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";

beforeEach(() => {
    courierCheckout.courierItems = [];
    PLAN.itemId = undefined;
    courierCheckout.measureRefusals = [];
});

describe("CheckoutView — a refused breakdown row refuses the order before the click", () => {
    it("a named item no longer offered: button disabled, the reason beside it, no total", async () => {
        courierCheckout.courierItems = [{ id: "ride-short", name: "Short ride", price: "2", available: true }];
        PLAN.itemId = "ride-long";
        render(<CheckoutView sellerAddress={SELLER} />);
        const sentence = "The seller named an item from Courier for this order, and Courier no longer offers it. This order cannot be placed.";
        // The courier's row says so and shows no figure: no payment of zero stands for the order.
        expect((await screen.findByTestId("kit-row-refusal-agreement-1")).textContent).toBe(sentence);
        expect(screen.queryByTestId("kit-row-payment-agreement-1")).toBeNull();
        expect(screen.getByTestId("kit-row-payment-lead")).toBeInTheDocument();
        expect(screen.getByTestId("btn-place-order")).toBeDisabled();
        expect(screen.getByTestId("checkout-refusals").textContent).toBe(sentence);
        expect(screen.queryByTestId("cart-kit-total")).toBeNull();
        expect(screen.queryByTestId("checkout-locked-total")).toBeNull();
        expect(screen.queryByTestId("checkout-bond-arithmetic")).toBeNull();
    });

    it("a rate quantity that does not resolve: button disabled, the reason beside it, no total", async () => {
        // A rate item whose quantity source reads a clause value this order
        // does not carry.
        courierCheckout.courierItems = [{
            id: "haul", name: "Haul", price: "1", available: true,
            pricingPolicy: "rate", rateUnit: "km", rateQuantitySource: "order-geodistance",
        }];
        render(<CheckoutView sellerAddress={SELLER} />);
        await screen.findByTestId("kit-row-refusal-agreement-1");
        expect(screen.getByTestId("btn-place-order")).toBeDisabled();
        expect(screen.getByTestId("checkout-refusals").textContent).toBe(
            "Priced by rate (km), but this order carries no value its quantity source can read.",
        );
        expect(screen.queryByTestId("cart-kit-total")).toBeNull();
        expect(screen.queryByTestId("checkout-locked-total")).toBeNull();
    });

    it("a co-seller with no available item: no figure, its own notice, button disabled, no total", async () => {
        render(<CheckoutView sellerAddress={SELLER} />);
        const notice = await screen.findByTestId("kit-row-refusal-agreement-1");
        const sentence = "Courier offers no available item for this order, or its catalog could not be read. This order cannot be placed.";
        expect(notice.textContent).toBe(sentence);
        expect(screen.queryByTestId("kit-row-payment-agreement-1")).toBeNull();
        expect(screen.getByTestId("btn-place-order")).toBeDisabled();
        expect(screen.getByTestId("checkout-refusals").textContent).toBe(sentence);
        expect(screen.queryByTestId("cart-kit-total")).toBeNull();
        expect(screen.queryByTestId("checkout-locked-total")).toBeNull();
    });

    it("a required catalog measure missing: button disabled, the walk's sentence beside it", async () => {
        courierCheckout.courierItems = [{ id: "ride-short", name: "Short ride", price: "2", available: true }];
        const sentence = "This order's \"Cargo\" term needs \"Mass\", which it reads from each catalog item's \"massGrams\" — and the items on this order don't supply it. The seller's catalog must state it before this order can be placed.";
        courierCheckout.measureRefusals = [sentence];
        render(<CheckoutView sellerAddress={SELLER} />);
        const line = await screen.findByTestId("checkout-refusals");
        expect(line.textContent).toBe(sentence);
        expect(screen.getByTestId("btn-place-order")).toBeDisabled();
    });

    it("every row priced: button enabled, no refusal line, the total shown", async () => {
        courierCheckout.courierItems = [{ id: "ride-short", name: "Short ride", price: "2", available: true }];
        render(<CheckoutView sellerAddress={SELLER} />);
        const total = await screen.findByTestId("cart-kit-total");
        expect(total.textContent).toMatch(/^7(\.0*)?$/);
        expect(screen.getByTestId("checkout-locked-total")).toBeInTheDocument();
        expect(screen.queryByTestId("checkout-refusals")).toBeNull();
        expect(screen.getByTestId("btn-place-order")).not.toBeDisabled();
    });

    // No wallet: `useCommerce` answers no address, and the page calls no wagmi
    // account hook (the module's wagmi mock has none, and would throw).
    it("no wallet, read present: the cart, each order's seller and payment and the totals show, and a wallet gate holds none of them", async () => {
        courierCheckout.courierItems = [{ id: "ride-short", name: "Short ride", price: "2", available: true }];
        const { container } = render(<CheckoutView sellerAddress={SELLER} />);
        await screen.findByTestId("cart-kit-total");
        expect(container.textContent).toMatch(/Meal/);
        expect(screen.getByTestId("kit-row-payment-agreement-1").textContent).toMatch(/^2(\.0*)?$/);
        expect(screen.getByTestId("checkout-locked-total")).toBeInTheDocument();
        for (const gate of screen.queryAllByTestId("wallet-gate")) {
            expect(gate.textContent).not.toMatch(/Meal|Courier|Locked at commit/);
        }
        expect(container.textContent).not.toMatch(CONNECT_PROMPT);
    });

    it("every row priced: the locked figure is the buyer's bonds by the SDK's calculateBonds, order by order", async () => {
        courierCheckout.courierItems = [{ id: "ride-short", name: "Short ride", price: "2", available: true }];
        render(<CheckoutView sellerAddress={SELLER} />);
        await screen.findByTestId("cart-kit-total");
        // The root order pays 5 (running total 5); the sub-order pays 2 (running total 7).
        const unit = 10n ** 18n;
        const root = calculateBonds(5n * unit, 5n * unit);
        const sub = calculateBonds(7n * unit, 2n * unit);
        expect(sub.sellerBond).not.toBe(sub.buyerBond);
        expect(screen.getByTestId("checkout-locked-total").textContent).toBe(tokenFigure(root.buyerBond + sub.buyerBond, 18));
    });
});
