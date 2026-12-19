/**
 * CheckoutView without Web Crypto — an order carrying a private clause needs
 * a blinding value drawn from the browser's Web Crypto. Where the browser has
 * none, the page renders, says in words why the order cannot be placed, and
 * holds the place-order button; it never throws while it renders, and
 * nothing is signed without a value.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";
import { pinSpec } from "../lib/primeClauseSpecs";
import { render, screen } from "@testing-library/react";
import { CO_SELLER, DENOM, SELLER, subOrderPlan } from "../support/checkoutPageMock";

// The private clause's key, set once its spec is pinned (the sdk mock reads it lazily).
const PRIVATE_KEY = vi.hoisted(() => ({ key: "" }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
// The courier's catalog: what the sub-order is priced from. Each test sets it.
const STATE = vi.hoisted(() => ({
    courierItems: [] as Array<Record<string, unknown>>,
    itemId: undefined as string | undefined,
    measureRefusals: [] as string[],
}));
vi.mock("@/lib/registries/useRegisteredCatalogs", async () => {
    const { catalogsMock, kitchen, courier } = await import("../support/checkoutPageMock");
    return catalogsMock(kitchen(), courier(() => STATE.courierItems));
});
vi.mock("@/lib/registries/useMemberBoundAssemblies", async () => (await import("../support/checkoutPageMock")).twoOrderDesignMock());
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => DENOM,
    agreementClauses: () => ({ [PRIVATE_KEY.key]: {} }),
    planSubOrderSellers: () => subOrderPlan(CO_SELLER, STATE.itemId),
}));
vi.mock("@/lib/checkout", async () => (await import("../support/checkoutPageMock")).checkoutMock());
// The walk's own measure refusal, as the page reads it before the click; its
// computation is tested over a real spec in tests/lib/catalogueMeasuresWalk.test.ts.
vi.mock("@/lib/checkout/assemblyCheckout", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/assemblyCheckout")>()),
    checkoutMeasureRefusals: () => STATE.measureRefusals,
}));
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

const PRIVATE = pinSpec({
    clauseId: "test-checkout-private",
    version: 1,
    title: "Private grade",
    description: "A private committed value with few possibilities.",
    fields: [
        { name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" },
        { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
    ],
});

beforeAll(async () => {
    PRIVATE_KEY.key = PRIVATE.clauseKey;
    setClauseSpecFetcher(async () => PRIVATE.bytes);
    await loadClauseSpec(PRIVATE.clauseKey, "mem://checkout-private");
});

beforeEach(() => {
    STATE.courierItems = [{ id: "ride-short", name: "Short ride", price: "2", available: true }];
    STATE.itemId = undefined;
    STATE.measureRefusals = [];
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
