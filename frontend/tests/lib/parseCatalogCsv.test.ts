import { describe, expect, it } from "vitest";
import { parseUnits } from "viem";
import { parseCatalogCsv } from "@/lib/registries/parseCatalogCsv";

describe("parseCatalogCsv", () => {
    it("parses a minimal CSV with the required columns", () => {
        const csv = "name,price\nPizza,12.00\nSalad,8.50";
        const { items, errors } = parseCatalogCsv(csv);
        expect(errors).toEqual([]);
        expect(items).toHaveLength(2);
        expect(items[0]).toMatchObject({
            name: "Pizza",
            price: "12.00",
            available: true,
        });
        // No category column ⇒ no coined "General" default; the field is absent.
        expect(items[0].category).toBeUndefined();
        expect(items[1]).toMatchObject({ name: "Salad", price: "8.50" });
    });

    it("respects case-insensitive headers in any order", () => {
        const csv = "Price,NAME,Category\n10,Coffee,Drinks\n5,Croissant,Pastry";
        const { items, errors } = parseCatalogCsv(csv);
        expect(errors).toEqual([]);
        expect(items[0]).toMatchObject({ name: "Coffee", price: "10", category: "Drinks" });
        expect(items[1]).toMatchObject({ name: "Croissant", category: "Pastry" });
    });

    it("handles quoted fields with embedded commas and newlines", () => {
        const csv = 'name,price,description\n"Pizza, large","12.00","Two slices, plenty of cheese"\nSalad,8.50,"Crisp\ngreens"';
        const { items, errors } = parseCatalogCsv(csv);
        expect(errors).toEqual([]);
        expect(items).toHaveLength(2);
        expect(items[0].name).toBe("Pizza, large");
        expect(items[0].description).toBe("Two slices, plenty of cheese");
        expect(items[1].description).toBe("Crisp\ngreens");
    });

    it("escapes literal quotes via doubled-quote", () => {
        const csv = 'name,price\n"He said ""hi""",1';
        const { items } = parseCatalogCsv(csv);
        expect(items[0].name).toBe('He said "hi"');
    });

    it("reads a quotation mark inside a field as text, and keeps every row after it", () => {
        const { items, errors } = parseCatalogCsv('name,price\nPipe 5",10\nMug,3\nRod 6",4\nNut,1');
        expect(errors).toEqual([]);
        expect(items.map((i) => [i.name, i.price])).toEqual([['Pipe 5"', "10"], ["Mug", "3"], ['Rod 6"', "4"], ["Nut", "1"]]);
    });

    it("says which rows were not read when a quoted field is never closed", () => {
        const { items, errors } = parseCatalogCsv('name,price\nMug,3\n"Pipe,10\nCup,4');
        expect(items.map((i) => i.name)).toEqual(["Mug"]);
        expect(errors).toEqual(["Row 3: a field opens with a quotation mark that is never closed, so this row and every row after it were not read."]);
    });

    it("skips blank lines, and reads a header whose quote is never closed as that error", () => {
        expect(parseCatalogCsv("name,price\n\nMug,3\n  \n").items.map((i) => i.name)).toEqual(["Mug"]);
        expect(parseCatalogCsv('"name,price\nMug,3').errors[0]).toMatch(/^Row 1: .*never closed/);
    });

    it("parses optional numeric + boolean fields", () => {
        const csv = "name,price,massGrams,volumeMl,available\nA,1,250,500,true\nB,2,,,false";
        const { items, errors } = parseCatalogCsv(csv);
        expect(errors).toEqual([]);
        expect(items[0]).toMatchObject({
            massGrams: 250,
            volumeMl: 500,
            available: true,
        });
        expect(items[1].available).toBe(false);
        expect(items[1].massGrams).toBeUndefined();
    });

    it("parses optional parcel dimensions (L/W/D) as numbers", () => {
        const csv = "name,price,lengthMm,widthMm,heightMm\nBox,5,300,200,150\nDrink,2,,,";
        const { items, errors } = parseCatalogCsv(csv);
        expect(errors).toEqual([]);
        expect(items[0]).toMatchObject({
            name: "Box",
            lengthMm: 300,
            widthMm: 200,
            heightMm: 150,
        });
        // Non-parcel item leaves the dimensions absent (not coerced to 0).
        expect(items[1].lengthMm).toBeUndefined();
        expect(items[1].widthMm).toBeUndefined();
        expect(items[1].heightMm).toBeUndefined();
    });

    it("flags rows missing required fields and skips them", () => {
        const csv = "name,price\nA,1\n,2\nC,";
        const { items, errors } = parseCatalogCsv(csv);
        expect(items).toHaveLength(1);
        expect(items[0].name).toBe("A");
        expect(errors).toHaveLength(2);
        expect(errors[0]).toMatch(/Row 3:/);
        expect(errors[1]).toMatch(/Row 4:/);
    });

    it("fails fast if required header columns are missing", () => {
        const csv = "name,description\nPizza,Hot";
        const { items, errors } = parseCatalogCsv(csv);
        expect(items).toEqual([]);
        expect(errors[0]).toMatch(/Header row must include/);
    });

    it("returns empty on an empty file", () => {
        const { items, errors } = parseCatalogCsv("");
        expect(items).toEqual([]);
        expect(errors[0]).toMatch(/empty/i);
    });

    it("ignores unknown columns silently", () => {
        const csv = "name,price,sku,color\nA,1,SKU001,red";
        const { items, errors } = parseCatalogCsv(csv);
        expect(errors).toEqual([]);
        expect(items[0].name).toBe("A");
        expect((items[0] as unknown as { sku?: string }).sku).toBeUndefined();
    });

    // Checkout reads an item's price with `parseUnits(price, tokenDecimals)`
    // (sdk/src/memberCatalog.ts, `CatalogItemMetadata.price`): a human decimal
    // in whole token units. The parser hands on the decimal the member wrote,
    // trimmed, never a number re-rendered or a value in the smallest unit.
    it.each([
        [" 12.50 ", "12.50", 12_500_000n],
        ["0.000001", "0.000001", 1n],
        ["180", "180", 180_000_000n],
    ])("the price cell %j reaches checkout as %s, %s smallest units of a six-decimal token", (cell, price, units) => {
        const { items, errors } = parseCatalogCsv(`name,price\nItem,"${cell}"`);
        expect(errors).toEqual([]);
        expect(items[0].price).toBe(price);
        expect(parseUnits(items[0].price, 6)).toBe(units);
    });

    it("a price written with more digits than the token's decimals still reaches checkout as written", () => {
        // The parser does not know the token; checkout's conversion refuses or rounds.
        const { items } = parseCatalogCsv("name,price\nItem,1.1234567");
        expect(items[0].price).toBe("1.1234567");
    });

    it("normalizes CRLF line endings", () => {
        const csv = "name,price\r\nA,1\r\nB,2";
        const { items, errors } = parseCatalogCsv(csv);
        expect(errors).toEqual([]);
        expect(items).toHaveLength(2);
    });
});
