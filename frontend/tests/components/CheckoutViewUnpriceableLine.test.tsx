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
import { render, screen } from "@testing-library/react";

const SELLER = "0x00000000000000000000000000000000000000aa";
const DENOM = "0x00000000000000000000000000000000000000d2";

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
const STATE = vi.hoisted(() => ({
    courierItems: [] as Array<Record<string, unknown>>,
}));
const CATALOG_LIST = vi.hoisted(() => [
    {
        address: "0x00000000000000000000000000000000000000aa",
        name: "Kitchen",
        defaultTokenAddress: "0x00000000000000000000000000000000000000d2",
        acceptedTokens: [{ address: "0x00000000000000000000000000000000000000d2", symbol: "DNM" }],
        items: [],
    },
    {
        address: "0x00000000000000000000000000000000000000cc",
        name: "Courier",
        defaultTokenAddress: "0x00000000000000000000000000000000000000d2",
        acceptedTokens: [{ address: "0x00000000000000000000000000000000000000d2", symbol: "DNM" }],
        get items() { return STATE.courierItems; },
    },
]);
const CATALOGS = { read: { status: "present", value: CATALOG_LIST } };
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => CATALOGS }));
const BOUND_LIST = vi.hoisted(() => [{
    slug: "two",
    name: "Two",
    hydratedAssembly: { assembly: { agreements: [{ id: "agreement-0" }, { id: "agreement-1" }], assemblyClauses: {} } },
    coSellerBindings: [],
}]);
const BOUND = { status: "present", value: BOUND_LIST };
vi.mock("@/lib/registries/useMemberBoundAssemblies", () => ({
    useMemberBoundAssemblies: () => BOUND,
    withBoundCoSellers: (a: unknown) => a,
}));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => DENOM,
    agreementClauses: () => ({}),
    planSubOrderSellers: () => [{
        node: { nodeId: "agreement-1", clauses: {} },
        seller: "0x00000000000000000000000000000000000000cc",
        itemId: undefined,
    }],
}));
vi.mock("@/lib/checkout", () => ({
    useCommerce: () => ({ address: undefined }),
    useCheckout: () => ({
        decimals: 18, decimalsReady: true, balance: undefined, needsAuthorization: () => false, authorize: vi.fn(),
        authorization: { isPending: false, isConfirming: false, isSuccess: false, isError: false },
        signRoot: vi.fn(), signAndShare: vi.fn(),
        order: { step: "idle", error: null, payload: null },
    }),
}));
// The lead seller's cart line, as the cart snapshotted it from the catalog.
const CART = vi.hoisted(() => ({ items: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/checkout/assemblyCheckout", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/assemblyCheckout")>()),
    checkoutMeasureRefusals: () => [],
}));
vi.mock("@/lib/checkout/cartStore", () => ({ useCartStore: () => CART }));
vi.mock("@/lib/checkout/dispatchRace", () => ({ useDispatchRace: () => ({ result: null }), postToAgentEndpoint: vi.fn() }));
vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false, allowanceKnown: true }) }));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ runWithApproval: vi.fn() }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: undefined }) }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "pending" }, refetch: () => {} }) }));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => vi.fn() }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/components/runtime/DispatchRacePanel", () => ({ DispatchRacePanel: () => null }));
vi.mock("@/components/runtime/SellerCatalogPicker", () => ({ SellerCatalogPicker: () => null }));
vi.mock("@/components/runtime/CommitmentSharePanel", () => ({ CommitmentSharePanel: () => null }));
vi.mock("@/app/(app)/s/checkout/_components/SwapFundingPanel", () => ({ SwapFundingPanel: () => null }));

import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

const cartLine = (price: string) => ({ sellerId: SELLER, catalogItemId: "meal", name: "Meal", price, quantity: 1 });
const sentence = (seller: string, item: string, price: string) =>
    `${seller} lists "${item}" at "${price}", which is not an amount this token can carry. This order cannot be placed.`;

beforeEach(() => {
    STATE.courierItems = [{ id: "ride", name: "Ride", price: "2", available: true }];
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
        STATE.courierItems = [{ id: "ride", name: "Ride", price: "abc", available: true }];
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
