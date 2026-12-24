/**
 * CheckoutView without Web Crypto — an order carrying a private clause needs
 * a blinding value drawn from the browser's Web Crypto. Where the browser has
 * none, the page renders, says in words why the order cannot be placed, and
 * holds the place-order button; it never throws while it renders, and
 * nothing is signed without a value.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SELLER } from "../support/parties";
import { loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";
import { privateGradeClause } from "../support/privateGradeClause";
import { render, screen } from "@testing-library/react";
import { CO_SELLER, DENOM, subOrderPlan } from "../support/checkoutPageMock";

// The private clause's key, set once its spec is pinned (the sdk mock reads it lazily).
const PRIVATE_KEY = vi.hoisted(() => ({ key: "" }));

// The item the seller named for the courier, when it named one. Each test sets it.
const PLAN = vi.hoisted(() => ({ itemId: undefined as string | undefined }));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => DENOM,
    agreementClauses: () => ({ [PRIVATE_KEY.key]: {} }),
    planSubOrderSellers: () => subOrderPlan(CO_SELLER, PLAN.itemId),
}));
vi.mock("@/lib/checkout/cartStore", async () => (await import("../support/checkoutPageMock")).cartMock());

import { courierCheckout } from "../support/checkoutPageCourier";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

const PRIVATE = privateGradeClause("test-checkout-private");

beforeAll(async () => {
    PRIVATE_KEY.key = PRIVATE.clauseKey;
    setClauseSpecFetcher(async () => PRIVATE.bytes);
    await loadClauseSpec(PRIVATE.clauseKey, "mem://checkout-private");
});

beforeEach(() => {
    courierCheckout.courierItems = [{ id: "ride-short", name: "Short ride", price: "2", available: true }];
    PLAN.itemId = undefined;
    courierCheckout.measureRefusals = [];
});

afterEach(() => { vi.unstubAllGlobals(); });

describe("CheckoutView — no Web Crypto to draw a private term's value", () => {
    it("renders, says why the order cannot be placed, and holds the button", async () => {
        vi.stubGlobal("crypto", {});
        render(<CheckoutView sellerAddress={SELLER} />);
        const line = await screen.findByTestId("checkout-refusals");
        expect(line.textContent).toContain("This order cannot be placed in this browser: a private term needs a random value drawn by the browser's Web Crypto");
        expect(screen.getByTestId("btn-place-order")).toBeDisabled();
    });
});
