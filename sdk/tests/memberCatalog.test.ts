import { describe, expect, it } from "vitest";

import {
    parseMemberCatalogDocument,
    type MemberCatalogMetadata,
} from "../src/memberCatalog.js";
import { keyOf } from "./specFixtures.js";
import { ANVIL_ACCOUNTS } from "../../test/fixtures/anvilAccounts.js";

const subjectAddress = ANVIL_ACCOUNTS[1];

const VALID_DOC: MemberCatalogMetadata = {
    subjectAddress,
    items: [
        {
            id: "item1",
            name: "Margherita",
            description: "Classic pizza",
            price: "0.01",
            category: "Pizza",
            available: true,
        },
    ],
    version: "1",
};

describe("parseMemberCatalogDocument (strict)", () => {
    it("parses a valid catalog document", () => {
        const parsed = parseMemberCatalogDocument(VALID_DOC);
        expect(parsed.subjectAddress).toBe(subjectAddress);
        expect(parsed.items).toHaveLength(1);
        expect(parsed.items[0].name).toBe("Margherita");
        expect(parsed.version).toBe("1");
    });

    it("accepts an empty item list", () => {
        const parsed = parseMemberCatalogDocument({ ...VALID_DOC, items: [] });
        expect(parsed.items).toEqual([]);
    });

    it("throws when items is missing", () => {
        expect(() => parseMemberCatalogDocument({ subjectAddress, version: "1" }))
            .toThrow(/items must be an array/);
    });

    it("throws when subjectAddress is malformed", () => {
        expect(() => parseMemberCatalogDocument({ ...VALID_DOC, subjectAddress: "not-an-address" }))
            .toThrow(/subjectAddress must be a 20-byte hex address/);
    });

    it("throws when an item is missing a required field (available)", () => {
        expect(() => parseMemberCatalogDocument({
            subjectAddress,
            version: "1",
            items: [{ id: "i1", name: "X", price: "1" }],
        })).toThrow(/items\[0\]\.available must be a boolean/);
    });

    it("rejects an out-of-set pricingPolicy", () => {
        expect(() => parseMemberCatalogDocument({
            subjectAddress,
            version: "1",
            items: [{ id: "i1", name: "X", price: "1", available: true, pricingPolicy: "auction" }],
        })).toThrow(/pricingPolicy must be one of/);
    });

    it("carries a rate item's pricingPolicy/rateUnit/rateQuantitySource through a parse", () => {
        const parsed = parseMemberCatalogDocument({
            subjectAddress,
            version: "1",
            items: [{
                id: "i1", name: "Courier leg", price: "2", available: true,
                pricingPolicy: "rate", rateUnit: "km", rateQuantitySource: "order-geodistance",
            }],
        });
        expect(parsed.items[0]).toMatchObject({
            pricingPolicy: "rate",
            rateUnit: "km",
            rateQuantitySource: "order-geodistance",
        });
    });

    it("carries lengthMm/widthMm/heightMm + mass/volume through a parse (physical dims floor)", () => {
        const parsed = parseMemberCatalogDocument({
            subjectAddress,
            version: "1",
            items: [{
                id: "i1", name: "Box", price: "1", available: true,
                massGrams: 500, volumeMl: 1000, lengthMm: 300, widthMm: 200, heightMm: 150,
            }],
        });
        expect(parsed.items[0]).toMatchObject({
            massGrams: 500, volumeMl: 1000, lengthMm: 300, widthMm: 200, heightMm: 150,
        });
    });

    it("carries the catalog-sourced clauseValues map through a parse", () => {
        const clauseValues = {
            [keyOf("figaro-hazmat")]: { unNumber: "UN1203", properShippingName: "Petrol", hazardClass: "3" },
        };
        const parsed = parseMemberCatalogDocument({
            subjectAddress,
            version: "1",
            items: [{ id: "i1", name: "Drum", price: "1", available: true, clauseValues }],
        });
        expect(parsed.items[0].clauseValues).toEqual(clauseValues);
    });

    it("parses the optional unitSystem preference", () => {
        const parsed = parseMemberCatalogDocument({ ...VALID_DOC, unitSystem: "imperial" });
        expect(parsed.unitSystem).toBe("imperial");
    });
});

describe("parseMemberCatalogDocument — the edges of each check", () => {
    it("keeps each text field of an item as its own value, and names the field it refuses", () => {
        const item = { id: "item1", name: "Margherita", description: "Classic pizza", price: "0.01", category: "Pizza", image: "ipfs://picture", available: true };
        const parsed = parseMemberCatalogDocument({ ...VALID_DOC, items: [item] });
        expect(parsed.items[0]).toMatchObject(item);
        for (const field of ["id", "description", "category", "image"]) {
            expect(() => parseMemberCatalogDocument({ ...VALID_DOC, items: [{ ...item, [field]: 7 }] } as never)).toThrow(`.${field} must be a string.`);
        }
    });

    it("refuses a pricing policy or a unit system of null: null is not absent", () => {
        const item = VALID_DOC.items[0];
        expect(() => parseMemberCatalogDocument({ ...VALID_DOC, items: [{ ...item, pricingPolicy: null }] } as never)).toThrow(/pricingPolicy must be a string\./);
        expect(() => parseMemberCatalogDocument({ ...VALID_DOC, unitSystem: null } as never)).toThrow(/unitSystem must be a string\./);
    });
});
