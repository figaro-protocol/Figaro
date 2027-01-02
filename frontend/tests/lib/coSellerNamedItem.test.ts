/**
 * coSellerNamedItem — a seller's co-seller binding may name ONE item in each
 * co-seller's own catalog. The buyer's breakdown and the checkout walk price
 * that co-seller's sub-order from the named item; an item the co-seller's
 * catalog no longer offers refuses the checkout, never a payment of zero and
 * never another item in its place. Without a named item, the co-seller's first
 * available item prices it, as before.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { planProcessOrders } from "@/lib/checkout/processDesignCheckout";
import { buyerBondLegs, deriveKitBreakdown } from "@/lib/checkout/checkoutDerivations";
import { requiredCoSellerClauses } from "@/lib/registries/processDesignChoices";
import type { BoundProcessDesign } from "@/lib/registries/useMemberBoundProcessDesigns";
import { parseMemberCatalogDocument } from "@figaro-protocol/sdk";
import { primeClauseSpecs, referenceProcessDesign } from "./primeClauseSpecs";
import { BUYER, TOKEN, SELLER, SELLER_2 as COURIER } from "../support/parties";

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x0Dac9D673a37cEAfc220eb0B5646375A6Eb88cb5" }));


const catalogsWith = (courierItems: Array<{ id: string; name: string; price: string; available: boolean }>) => [
    { address: SELLER, name: "Kitchen", items: [] },
    { address: COURIER, name: "Courier", items: courierItems },
] as never;

const bound = (itemIds?: Record<string, string>): BoundProcessDesign => {
    const hydratedProcessDesign = referenceProcessDesign("local-commerce.json");
    const [clauseKey] = requiredCoSellerClauses(hydratedProcessDesign);
    return {
        slug: "process-design-test",
        name: "Local commerce",
        hydratedProcessDesign,
        coSellerBindings: [{ clauseKey: clauseKey as `0x${string}`, addresses: [COURIER], ...(itemIds ? { itemIds } : {}) }],
    };
};

const ITEMS = [
    { id: "ride-short", name: "Short ride", price: "2", available: true },
    { id: "ride-long", name: "Long ride", price: "5", available: true },
];

const breakdown = (processDesign: BoundProcessDesign, items: typeof ITEMS) => deriveKitBreakdown({
    pickedProcessDesign: processDesign,
    leadAddress: SELLER,
    sellerCatalogs: catalogsWith(items),
    cartTotal: 10n,
    clauseFills: {},
    subOrderQuantities: {},
    subOrderUnitPrices: {},
    tokenDecimals: 0,
    raceOutcome: null,
    sellerSelection: null,
});

const plan = (processDesign: BoundProcessDesign, items: typeof ITEMS) => planProcessOrders(
    {
        buyer: BUYER,
        leadSellerAddress: SELLER,
        token: TOKEN,
        payment: 10n,
        lineItems: [{ itemId: "meal", name: "Meal", quantity: 1, unitPrice: "10" }],
        processDesign,
        sellerCatalogs: catalogsWith(items),
        tokenDecimals: 0,
        salt: () => 1n,
        deadline: 4_000_000_000n,
    },
    { chainId: 31337 },
);

describe("the buyer's breakdown row for a co-seller's named item", () => {
    beforeAll(async () => { await primeClauseSpecs(); });

    it("named and offered: the row prices the named item", () => {
        const row = breakdown(bound({ [COURIER]: "ride-long" }), ITEMS)!.rows[1]!;
        expect(row.pricing?.item?.id).toBe("ride-long");
        expect(row.payment).toBe(5n);
    });

    it("named and no longer offered: the row carries the refusal, never another item", () => {
        const row = breakdown(bound({ [COURIER]: "ride-long" }), [ITEMS[0]!])!.rows[1]!;
        expect(row.pricing?.issue).toBe("named-item-not-offered");
        expect(row.pricing?.item).toBeNull();
    });

    it("a refused row: the breakdown names the refusal and sums no total", () => {
        const kit = breakdown(bound({ [COURIER]: "ride-long" }), [ITEMS[0]!])!;
        expect(kit.total).toBeNull();
        expect(kit.refusals).toEqual([
            "The seller named an item from Courier for this order, and Courier no longer offers it. This order cannot be placed.",
        ]);
    });

    it("no available item: the row carries its own refusal and the breakdown sums no total", () => {
        const kit = breakdown(bound(), [])!;
        expect(kit.rows[1]!.pricing?.issue).toBe("no-item");
        expect(kit.total).toBeNull();
        expect(kit.refusals).toEqual([
            "Courier offers no available item for this order, or its catalog could not be read. This order cannot be placed.",
        ]);
    });

    it("every row priced: the total sums every row and nothing is refused", () => {
        const kit = breakdown(bound(), ITEMS)!;
        expect(kit.total).toBe(12n);
        expect(kit.refusals).toEqual([]);
    });

    it("unnamed: the row prices the co-seller's first available item", () => {
        const row = breakdown(bound(), ITEMS)!.rows[1]!;
        expect(row.pricing?.item?.id).toBe("ride-short");
        expect(row.payment).toBe(2n);
    });
});

describe("the checkout walk for a co-seller's named item", () => {
    beforeAll(async () => { await primeClauseSpecs(); });

    it("named and offered: the sub-order commits the named item's payment and line item", async () => {
        const orders = await plan(bound({ [COURIER]: "ride-long" }), ITEMS);
        const sub = orders.find((o) => o.commitment.seller.toLowerCase() === COURIER)!;
        expect(sub.commitment.payment).toBe(5n);
        expect(JSON.stringify(sub.agreement.clauses)).toContain("ride-long");
    });

    // The buyer reads one sentence for one fault, whichever of the two refuses.
    it.each([
        ["a named item no longer offered", { [COURIER]: "ride-long" }, [ITEMS[0]!]],
        ["no available item", undefined, []],
        ["a quantity the buyer has not entered", undefined, [
            { id: "ride-rate", name: "Ride by the stop", price: "2", available: true, pricingPolicy: "rate", rateUnit: "stop", rateQuantitySource: "checkout-quantity" },
        ]],
    ] as const)("%s: the walk refuses in the breakdown's own sentence and commits nothing", async (_fault, itemIds, items) => {
        const design = bound(itemIds as Record<string, string> | undefined);
        const [refusal] = breakdown(design, items as never)!.refusals;
        expect(refusal).toContain("Courier");
        await expect(plan(design, items as never)).rejects.toThrow(refusal!);
    });

    it("unnamed: the sub-order commits the first available item, as before", async () => {
        const orders = await plan(bound(), ITEMS);
        const sub = orders.find((o) => o.commitment.seller.toLowerCase() === COURIER)!;
        expect(sub.commitment.payment).toBe(2n);
    });
});

// The join from a co-seller's published catalog to the breakdown and the walk:
// the catalog is a document read as bytes and parsed as a reader parses it.
// The first item is marked unavailable and the two prices differ, so a parser
// that dropped an item's availability or its price shows in the row and in
// the committed payment.
describe("a co-seller's catalog read from its published document", () => {
    beforeAll(async () => { await primeClauseSpecs(); });

    const published = () => parseMemberCatalogDocument(JSON.parse(JSON.stringify({
        subjectAddress: COURIER,
        version: "1",
        items: [
            { id: "ride-short", name: "Short ride", price: "2", available: false },
            { id: "ride-long", name: "Long ride", price: "5", available: true },
        ],
    })), "a reader").items as unknown as typeof ITEMS;

    it("unnamed: the breakdown and the walk price the first item the document offers as available", async () => {
        const row = breakdown(bound(), published())!.rows[1]!;
        expect(row.pricing?.item?.id).toBe("ride-long");
        expect(row.payment).toBe(5n);
        const orders = await plan(bound(), published());
        const sub = orders.find((o) => o.commitment.seller.toLowerCase() === COURIER)!;
        expect(sub.commitment.payment).toBe(row.payment);
    });

    it("named and marked unavailable in the document: the row carries the refusal", () => {
        const row = breakdown(bound({ [COURIER]: "ride-short" }), published())!.rows[1]!;
        expect(row.pricing?.issue).toBe("named-item-not-offered");
    });
});

describe("the swap legs the funding panel quotes, from the breakdown the page shows", () => {
    beforeAll(async () => { await primeClauseSpecs(); });

    it("one leg for each planned order, each the bond that order's commitment locks", async () => {
        const processDesign = bound({ [COURIER]: "ride-long" });
        const legs = buyerBondLegs(breakdown(processDesign, ITEMS), null);
        const orders = await plan(processDesign, ITEMS);
        // The lead's order pays 10 and the courier's 5: two different bonds.
        expect(orders.map((o) => o.commitment.payment)).toEqual([10n, 5n]);
        expect(legs).toEqual(orders.map((o) => 2n * o.commitment.payment));
    });

    it("a refused row: no leg is quoted", () => {
        expect(buyerBondLegs(breakdown(bound({ [COURIER]: "ride-long" }), [ITEMS[0]!]), 30n)).toBeNull();
    });

    it("a process of one order has no breakdown: one leg, its whole lock, or none while the lock is unknown", () => {
        expect(buyerBondLegs(null, 20n)).toEqual([20n]);
        expect(buyerBondLegs(null, null)).toBeNull();
    });
});
