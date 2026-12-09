import { describe, expect, it } from "vitest";
import { parseCatalogCsv } from "@/lib/registries/parseCatalogCsv";

// A catalog item's price is written in the amount grammar
// (`isDecimalAmountString`): the import refuses any other price, naming the
// row, the item and the reason, and never coerces it ("1,000" is not 1000).
describe("parseCatalogCsv: the price", () => {
    it.each(["abc", "1,000", "-5", ".5", "5.", "$5", "1e3"])("refuses the row whose price is %j, naming the item", (price) => {
        const csv = `name,price\nRivets,"${price}"\nBolts,2.5`;
        const { items, errors } = parseCatalogCsv(csv);
        expect(items.map((i) => i.name)).toEqual(["Bolts"]);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatch(/^Row 2 \("Rivets"\): price must be a decimal amount in whole token units/);
        expect(errors[0]).toContain(`(got "${price}")`);
    });

    it.each(["0", "180", "0.25", "12.00"])("keeps a price in the grammar as written: %j", (price) => {
        const { items, errors } = parseCatalogCsv(`name,price\nRivets,${price}`);
        expect(errors).toEqual([]);
        expect(items[0].price).toBe(price);
    });
});
