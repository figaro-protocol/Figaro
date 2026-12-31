/** One catalog item, priced: what the suites of the checkout plan's pricing share. */
import type { Address } from "viem";
import { resolveSubOrderPricing, type PricingCatalog } from "../src/checkoutPlan.js";
import type { SpecSource } from "../src/projection.js";
import { SELLER } from "./parties.js";
import { specSourceOf } from "./specFixtures.js";

/** The price the plan reads for one order of a seller whose catalog lists one
 *  item, `i1`, at `price`: a fixed price, or by `rate` when it is given. */
export function priceOne(price: string, tokenDecimals: number, over: {
    seller?: Address;
    clauses?: Record<string, Record<string, unknown>>;
    specs?: SpecSource;
    rate?: { rateUnit: string; rateQuantitySource: string };
    checkoutQuantity?: number;
} = {}) {
    const { seller = SELLER, clauses = {}, specs = specSourceOf([]), rate, checkoutQuantity } = over;
    const item = { id: "i1", name: "Rivets", price, available: true, ...(rate && { pricingPolicy: "rate", ...rate }) };
    return resolveSubOrderPricing({
        node: { clauses }, seller, sellerCatalogs: [{ address: seller, items: [item] }] as unknown as PricingCatalog[],
        tokenDecimals, specs, checkoutQuantity,
    });
}
