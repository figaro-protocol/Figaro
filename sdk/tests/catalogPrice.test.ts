/**
 * A catalog item's price: the amount grammar (`isDecimalAmountString`), the
 * catalog parser's refusal of a price outside it, and the checkout plan's
 * refusal (`issue: "unpriceable-price"`, never a throw and never a rounded
 * price) of a price it cannot carry exactly in the token's decimals.
 */
import { describe, expect, it } from "vitest";
import { isDecimalAmountString } from "../src/types.js";
import { parseMemberCatalogDocument } from "../src/memberCatalog.js";
import { listedPriceInSmallestUnit, resolveSubOrderPricing, type PricingCatalog } from "../src/checkoutPlan.js";
import { specSourceFromFixtures } from "./specFixtures.js";
import { ANVIL_ACCOUNTS } from "../../test/fixtures/anvilAccounts.js";

const SELLER = ANVIL_ACCOUNTS[7];
const NO_SPECS = specSourceFromFixtures([]);

function priceOne(price: string, tokenDecimals: number, rate = false) {
    const catalogs = [{
        address: SELLER,
        items: [{
            id: "i1", name: "Rivets", price, available: true,
            ...(rate ? { pricingPolicy: "rate", rateUnit: "km", rateQuantitySource: "checkout-quantity" } : {}),
        }],
    }] as unknown as PricingCatalog[];
    return resolveSubOrderPricing({
        node: { clauses: {} }, seller: SELLER, sellerCatalogs: catalogs, tokenDecimals,
        specs: NO_SPECS, checkoutQuantity: rate ? 3 : undefined,
    });
}

describe("isDecimalAmountString", () => {
    it.each(["0", "180", "0.25", "1000.000001", "007"])("accepts %s", (v) => {
        expect(isDecimalAmountString(v)).toBe(true);
    });
    it.each(["", "abc", "1,000", "1 000", "-1", "+1", ".5", "5.", ".", "1e3", "0x10", " 1", "1.2.3", "$5"])(
        "refuses %j",
        (v) => {
            expect(isDecimalAmountString(v)).toBe(false);
        },
    );
    it("refuses a non-string", () => {
        expect(isDecimalAmountString(5)).toBe(false);
    });
});

describe("listedPriceInSmallestUnit", () => {
    it("converts exactly", () => {
        expect(listedPriceInSmallestUnit("12.5", 6)).toBe(12_500_000n);
        expect(listedPriceInSmallestUnit("0.000001000", 6)).toBe(1n);
    });
    it.each([["", 6], ["abc", 6], ["1,000", 18], ["1.0000001", 6], ["0.5", 0]] as const)(
        "returns null for %j at %i decimals, never zero and never a rounded amount",
        (price, decimals) => {
            expect(listedPriceInSmallestUnit(price, decimals)).toBeNull();
        },
    );
});

describe("parseMemberCatalogDocument: the price", () => {
    const doc = (price: unknown) => ({
        subjectAddress: SELLER,
        version: "1",
        items: [{ id: "i1", name: "Rivets", price, available: true }],
    });

    it("accepts a price in the amount grammar", () => {
        expect(parseMemberCatalogDocument(doc("0.25")).items[0].price).toBe("0.25");
    });

    it.each(["abc", "1,000", "", "-1"])("refuses the catalog when a price is %j, naming the item's path", (price) => {
        expect(() => parseMemberCatalogDocument(doc(price), "catalog"))
            .toThrow(/^catalog\.items\[0\]\.price must be a decimal amount/);
    });
});

describe("resolveSubOrderPricing: an unpriceable price", () => {
    it("prices an exact amount in the token's smallest unit", () => {
        const p = priceOne("1.5", 6);
        expect(p.issue).toBeUndefined();
        expect(p.payment).toBe(1_500_000n);
    });

    it("reads trailing zeros past the token's decimals as the same amount", () => {
        const p = priceOne("1.5000000", 6);
        expect(p.issue).toBeUndefined();
        expect(p.payment).toBe(1_500_000n);
    });

    it.each(["abc", "1,000"])("does not throw on %j: refuses with unpriceable-price and payment 0n", (price) => {
        const p = priceOne(price, 18);
        expect(p.issue).toBe("unpriceable-price");
        expect(p.payment).toBe(0n);
        expect(p.unitPrice).toBe(0n);
        expect(p.item?.id).toBe("i1");
    });

    it("refuses a fraction finer than the token's decimals, never a rounded price", () => {
        const p = priceOne("1.0000005", 6);
        expect(p.issue).toBe("unpriceable-price");
        expect(p.payment).toBe(0n);
    });

    it("refuses a rate item's unpriceable rate the same way", () => {
        const p = priceOne("2,5", 18, true);
        expect(p.issue).toBe("unpriceable-price");
        expect(p.payment).toBe(0n);
    });

    it("prices a rate item's exact rate times its billed quantity", () => {
        const p = priceOne("2.5", 6, true);
        expect(p.issue).toBeUndefined();
        expect(p.unitPrice).toBe(2_500_000n);
        expect(p.payment).toBe(7_500_000n);
    });
});

describe("resolveSubOrderPricing: a listed price of zero", () => {
    it.each(["0", "0.00"])("refuses %j with unpriceable-price, fixed and by rate: the Core refuses a payment of zero", (price) => {
        for (const rate of [false, true]) {
            expect(priceOne(price, 6, rate)).toMatchObject({ issue: "unpriceable-price", payment: 0n });
        }
    });
});
