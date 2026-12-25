/**
 * The stand-ins the checkout page's unit tests share: the page's figures, the
 * seller's catalog, a design of two orders, and the hooks `CheckoutView` reads.
 *
 * Vitest hoists `vi.mock` above the imports, so a test reaches the functions
 * here from an async factory:
 *
 *     vi.mock("@/lib/checkout", async () => (await import("../support/checkoutPageMock")).checkoutMock());
 *
 * The stand-ins no test changes are registered by importing
 * `./checkoutPageQuiet` above the import of `CheckoutView`.
 */
import { vi } from "vitest";
import type { DispatchRaceStep, useDispatchRace } from "@/lib/checkout/dispatchRace";
import { BUYER, SELLER } from "./parties";

/** What the checkout and the sign page say to a wallet that is both sides of an order. */
export const ONE_WALLET_LINE = "This frontend does not place an order whose buyer and seller are one wallet; the SDK and the Core do.";
export const CO_SELLER = "0x00000000000000000000000000000000000000cc";
export const DENOM = "0x00000000000000000000000000000000000000d2";
export const FUNDING_TOKEN = "0x00000000000000000000000000000000000000f1";

const DENOM_ACCEPTED = { address: DENOM, symbol: "DNM" };

/** The seller's catalog; `over` replaces any field. */
export const kitchen = (over: Record<string, unknown> = {}) => ({
    address: SELLER, name: "Kitchen", defaultTokenAddress: DENOM, acceptedTokens: [DENOM_ACCEPTED], items: [] as unknown[], ...over,
});
/** The co-seller's catalog, its items read on every render. */
export const courier = (items: () => unknown[]) => ({
    address: CO_SELLER, name: "Courier", defaultTokenAddress: DENOM, acceptedTokens: [DENOM_ACCEPTED],
    get items() { return items(); },
});

/** The kitchen's one item, as its catalog lists it. */
export const MEAL = { id: "meal", name: "Meal", price: "5", available: true };
/** The courier's one ride, as its catalog lists it. */
export const RIDE = { id: "ride", name: "Ride", price: "2", available: true };
/** Another ride of the courier's, for a test whose seller named an item. */
export const SHORT_RIDE = { id: "ride-short", name: "Short ride", price: "2", available: true };

/** `useRegisteredCatalogs`, answering one read across renders. */
export function catalogsMock(...catalogs: unknown[]) {
    const answer = { read: { status: "present", value: catalogs } };
    return { useRegisteredCatalogs: () => answer };
}

/** `useRegisteredCatalogs`: the kitchen alone, accepting the denomination and the funding token. */
export const twoTokenKitchenMock = () => catalogsMock(kitchen({ acceptedTokens: [DENOM_ACCEPTED, { address: FUNDING_TOKEN, symbol: "FND" }] }));

/** `useRegisteredCatalogs`: the kitchen's meal and the courier's one ride. */
export const mealAndRideCatalogsMock = () => catalogsMock(kitchen({ items: [MEAL] }), courier(() => RIDES));
const RIDES = [RIDE];

/**
 * `useMemberBoundProcessDesigns`: one design, read anew on every render.
 * `agreements` are its orders; `more` adds what a test binds to it (co-seller
 * bindings, paths).
 */
export function designMock(slug: string, name: string, agreements: () => { id: string }[], more: () => Record<string, unknown> = () => ({})) {
    return {
        useMemberBoundProcessDesigns: () => ({
            status: "present",
            value: [{ slug, name, hydratedProcessDesign: { processDesign: { agreements: agreements(), processDesignClauses: {} } }, coSellerBindings: [], ...more() }],
        }),
        withBoundCoSellers: (a: unknown) => a,
    };
}

/** `useMemberBoundProcessDesigns`: one design, the same read across renders. */
export function heldDesignMock(slug: string, name: string, agreements: { id: string }[]) {
    const design = designMock(slug, name, () => agreements);
    const read = design.useMemberBoundProcessDesigns();
    return { ...design, useMemberBoundProcessDesigns: () => read };
}

/** `useMemberBoundProcessDesigns`: one design of two orders, the same read across renders. */
export const twoOrderDesignMock = () => heldDesignMock("two", "Two", [{ id: "agreement-0" }, { id: "agreement-1" }]);

/** One line of the cart, the meal at 5 as the cart snapshotted it; `over` replaces any field. */
export const cartLine = (over: Record<string, unknown> = {}) => ({ sellerId: SELLER, catalogItemId: "meal", name: "Meal", price: "5", quantity: 1, ...over });
/** The cart: one meal at 5. */
export const CART = { items: [cartLine()] };
export const cartMock = () => ({ useCartStore: () => CART });

/**
 * `@/lib/checkout`: the buyer's wallet (none by default) and the idle order
 * flow. `flow` is read on every call and replaces any of its members.
 */
export function checkoutMock(address: () => string | undefined = () => undefined, flow: (token: string, spender: string) => Record<string, unknown> = () => ({})) {
    return {
        useCommerce: () => ({ address: address() }),
        useCheckout: (token: string, spender: string) => ({
            decimals: 18, decimalsReady: true, balance: undefined, needsAuthorization: () => false, authorize: vi.fn(),
            authorization: { isPending: false, isConfirming: false, isSuccess: false, isError: false },
            signRoot: vi.fn(), signAndShare: vi.fn(),
            order: { step: "idle", error: null, payload: null },
            ...flow(token, spender),
        }),
    };
}

/** The plan of one sub-order, `agreement-1`, bound to `seller` and the item named for it. */
export const subOrderPlan = (seller?: string, itemId?: string) => [{ node: { nodeId: "agreement-1", clauses: {} }, seller, itemId }];

/**
 * `@figaro-protocol/sdk` for a design pinned to the denomination: the real
 * module, with the pin read as `DENOM`. `clauses` answers the clauses an
 * order composes (none by default), `plan` the sub-orders and their sellers,
 * and `designHash` the design's key; the real functions answer the two a test
 * leaves out.
 */
export function pinnedDesignSdkMock<M extends object>(actual: M, parts: {
    clauses?: (order: { id: string }) => Record<string, unknown>;
    plan?: () => unknown[];
    designHash?: string;
} = {}) {
    const { clauses, plan, designHash } = parts;
    return {
        ...actual,
        readUtilityTokenPin: () => DENOM,
        agreementClauses: (_design: unknown, order: { id: string }) => clauses?.(order) ?? {},
        ...(designHash ? { processDesignHashOf: () => designHash } : {}),
        ...(plan ? { planSubOrderSellers: plan } : {}),
    };
}

/** A design key for a test that reads none of what it names. */
export const DESIGN_HASH = `0x${"ab".repeat(32)}`;

/**
 * `@figaro-protocol/sdk` for a design whose sub-order no seller is bound to:
 * the design pinned to the denomination, composing no clause, its one
 * sub-order left for the buyer to fill.
 */
export const unboundSubOrderSdkMock = <M extends object>(actual: M) =>
    pinnedDesignSdkMock(actual, { designHash: DESIGN_HASH, plan: () => subOrderPlan() });

/**
 * What a test of the courier's sub-order sets, read by `./checkoutPageCourier`
 * and `courierSubOrderSdkMock`: the courier's catalog items, which the
 * sub-order is priced from; the item the seller named for the courier, when
 * it named one; and the walk's own measure refusals as the page reads them
 * before the click (computed over a real spec in
 * tests/lib/catalogueMeasuresWalk.test.ts).
 */
export const courierCheckout = {
    courierItems: [] as Array<Record<string, unknown>>,
    planItemId: undefined as string | undefined,
    measureRefusals: [] as string[],
};
/** `courierCheckout` as a test starts: the courier offers `items`, the seller named none of them, the walk refuses nothing. */
export function resetCourierCheckout(...items: Array<Record<string, unknown>>) {
    courierCheckout.courierItems = items;
    courierCheckout.planItemId = undefined;
    courierCheckout.measureRefusals = [];
}

/**
 * `@figaro-protocol/sdk` for a design whose sub-order is the courier's: the
 * design pinned to the denomination, composing `clauses()`, its one sub-order
 * bound to `CO_SELLER` and the item `courierCheckout.planItemId` names.
 */
export const courierSubOrderSdkMock = <M extends object>(actual: M, clauses: () => Record<string, unknown> = () => ({})) =>
    pinnedDesignSdkMock(actual, { clauses, plan: () => subOrderPlan(CO_SELLER, courierCheckout.planItemId) });

/** What a won race for `agreement-1` answers. */
export const WON_RACE = {
    nodeId: "agreement-1",
    blinding: {},
    selection: { seller: CO_SELLER, price: "2", item: { id: "ride", name: "Ride" } },
    salt: () => 1n,
    deadline: 9_999_999_999n,
    race: {},
};
/** The race as `DispatchRacePanel` reads it, at one step; `over` replaces any member. */
export function raceAt(step: DispatchRaceStep, over: Record<string, unknown> = {}) {
    return {
        step, error: null, candidates: [], repliedCount: 0, result: null, quoting: false,
        start: vi.fn(), reset: vi.fn(), pick: vi.fn(), selectNow: vi.fn(),
        ...over,
    } as unknown as ReturnType<typeof useDispatchRace>;
}

export const wonRaceMock = () => ({
    useDispatchRace: () => ({ result: WON_RACE, start: async () => undefined, reset: () => undefined }),
    postToAgentEndpoint: vi.fn(),
});

/** What the two swap-funding tests record of one checkout. */
export interface SwapRecord {
    /** The funding request each sign of each attempt received. */
    attempts: unknown[][];
    /** Each request `quoteBuyerFunding` returned, and how many orders it quoted. */
    quoted: Array<{ request: Record<string, unknown>; orders: number }>;
    /** The bonds the funding panel was asked about, per render. */
    marginAsked: unknown[];
    /** Whether no push channel is open for the buyer's wallet. */
    floor: boolean;
}

/** The order flow's signing steps, each recorded in `H`. */
export function recordedSigning(H: SwapRecord) {
    return {
        signRoot: vi.fn(async (_p: unknown, funding: unknown) => { H.attempts[H.attempts.length - 1].push(funding); return {}; }),
        // With `H.floor` set, each sub-order's share meets the links-only floor: the
        // flow keeps it for the tab and tells `onNotSent` (`signAndShare`).
        signAndShare: vi.fn(async (_p: unknown, funding: unknown, opts?: { onNotSent?: (p: unknown, reason: string) => void }) => {
            H.attempts[H.attempts.length - 1].push(funding);
            if (H.floor) opts?.onNotSent?.({}, "no-push-channel");
            return {};
        }),
        quoteBuyerFunding: async (previews: unknown[], funding: Record<string, unknown>) => {
            const request = { ...funding, legs: new Map() };
            H.quoted.push({ request, orders: previews.length });
            return request;
        },
    };
}

/** `@/lib/checkout` for a connected buyer whose signing steps are recorded in `H`; `flow` adds to the order flow. */
export function recordedCheckoutMock(H: SwapRecord, flow: () => Record<string, unknown>) {
    const signing = recordedSigning(H);
    return checkoutMock(() => BUYER, () => ({ ...flow(), ...signing }));
}

/**
 * The checkout walk of a root and `subOrders` sub-orders: it prepares their
 * signatures, signs each sub-order, then the root, and the attempt fails so
 * the buyer can place again.
 */
export const refusedWalk = (H: SwapRecord, subOrders: number) => async (_params: unknown, deps: {
    prepareSignatures?: (previews: unknown[]) => Promise<void>;
    signRoot: (p: unknown) => Promise<unknown>;
    signAndShare: (p: unknown) => Promise<unknown>;
}) => {
    H.attempts.push([]);
    await deps.prepareSignatures?.(Array.from({ length: subOrders + 1 }, () => ({})));
    for (let i = 0; i < subOrders; i++) await deps.signAndShare({});
    await deps.signRoot({});
    throw new Error("the relay refused");
};

/** The margin field's quote: 900 in, 909 signed at most; each ask recorded in `H`. */
export const recordedMargin = (H: SwapRecord) => () => ({
    marginFor: (bonds: unknown) => {
        H.marginAsked.push(bonds);
        return { text: "1", bps: 100, quotedInput: 900n, maxInput: 909n, refusal: null, venue: "uniswap-v3", decimals: 18, symbol: "FND", onChange: () => undefined };
    },
});
