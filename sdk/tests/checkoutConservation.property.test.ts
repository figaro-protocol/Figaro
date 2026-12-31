/**
 * Property-based checkout conservation (fast-check) — the payment figures the
 * commitments sign always add up:
 *
 *   - `reconstructOrdersFromProcessDesign` (the ONE process design → orders walk): for
 *     any acyclic process design and any per-node payments, each order's
 *     `runningTotal` is the exact prefix sum in commit order, the final
 *     order's equals the sum of ALL node payments (what FigaroCore's
 *     `runningTotal` check enforces), and every sub-order's
 *     topology leaf carries its parents' REAL order hashes.
 *   - `resolveSubOrderPricing` (live contributor pricing): the replay
 *     invariant the module promises — `payment = unitPrice × billedQuantity`,
 *     with rate items billed per STARTED unit (max(1, ceil(units))).
 *
 * Complements (never replaces) the fixture suites in
 * `reconstructOrders.test.ts` / `subOrderPlan.test.ts`.
 */
import fc from "fast-check";
import { parseUnits } from "viem";
import { describe, expect, it } from "vitest";
import { reconstructOrdersFromProcessDesign } from "../src/reconstructOrders.js";
import { resolveSubOrderPricing, type PricingCatalog } from "../src/checkoutPlan.js";
import type { HydratedProcessDesign } from "../src/process.js";
import { hydrateAuthored } from "./hydrate.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { addressArb } from "./propertyArbs.js";
import { BUYER, SELLER, TOKEN, CORE, CHAIN_ID, DEADLINE } from "./parties.js";

const NO_SPECS = specSourceFromFixtures([]);
const SPECS = specSourceFromFixtures(["figaro-commerce"]);

// ── Arbitraries ─────────────────────────────────────────────────────────────

/** An acyclic chain shape: node 0 is the root; node i>0 parents 1–2 earlier
 *  nodes. Payments are per-node uint96-ish values (no overflow at depth 6),
 *  each at least 1: the Core refuses a payment of zero (`ZeroPayment`). */
const chainArb = fc.integer({ min: 1, max: 6 }).chain((n) =>
    fc.record({
        payments: fc.array(fc.bigInt({ min: 1n, max: (1n << 96n) - 1n }), {
            minLength: n,
            maxLength: n,
        }),
        parents: fc.tuple(
            ...Array.from({ length: n }, (_, i) =>
                i === 0
                    ? fc.constant<number[]>([])
                    : fc.uniqueArray(fc.integer({ min: 0, max: i - 1 }), {
                          minLength: 1,
                          maxLength: Math.min(i, 2),
                      }),
            ),
        ),
    }),
);

function processDesignFrom(parents: readonly number[][]): HydratedProcessDesign {
    return hydrateAuthored({
        agreements: parents.map((ps, i) => ({
            id: `n${i}`,
            clauses: { [keyOf("figaro-commerce")]: {} },
            follows: ps.map((p) => `n${p}`),
        })),
    });
}

/** The orders of the chain `parents` shapes, node i paying `payments[i]`,
 *  with the payment given to each node by its id. */
async function ordersOf(payments: readonly bigint[], parents: readonly number[][]) {
    const paymentOf = new Map(payments.map((p, i) => [`n${i}`, p]));
    const orders = await reconstructOrdersFromProcessDesign(processDesignFrom(parents), {
        buyer: BUYER,
        token: TOKEN,
        chainId: CHAIN_ID,
        core: CORE,
        specs: SPECS,
        nodes: (planned) => ({ seller: SELLER, payment: paymentOf.get(planned.nodeId)! }),
        salt: () => 1n,
        deadline: DEADLINE,
    });
    return { paymentOf, orders };
}

/** A decimal price string valid for `parseUnits(price, decimals)`: up to
 *  `decimals` fractional digits. */
const priceArb = fc
    .integer({ min: 0, max: 18 })
    .chain((decimals) =>
        fc.record({
            decimals: fc.constant(decimals),
            whole: fc.integer({ min: 0, max: 1_000_000 }),
            frac: fc.array(fc.integer({ min: 0, max: 9 }), { maxLength: decimals }),
        }),
    )
    .map(({ decimals, whole, frac }) => ({
        decimals,
        price: frac.length > 0 ? `${whole}.${frac.join("")}` : `${whole}`,
    }))
    // A listed price of zero is refused (`unpriceable-price`), as FigaroCore
    // refuses a payment of zero; these properties are of prices above it.
    .filter(({ price }) => /[1-9]/.test(price));

// ── Properties ──────────────────────────────────────────────────────────────

describe("reconstructOrdersFromProcessDesign — payment conservation", () => {
    it("runningTotal is the exact prefix sum; the final order carries the total of all node payments", async () => {
        await fc.assert(
            fc.asyncProperty(chainArb, async ({ payments, parents }) => {
                const { paymentOf, orders } = await ordersOf(payments, parents);

                // Conservation: running total is the prefix sum in commit order…
                let running = 0n;
                for (const order of orders) {
                    // Each order pays the payment its node was given, so a
                    // payment moved to another node fails here.
                    expect(order.payment).toBe(paymentOf.get(order.nodeId));
                    running += order.payment;
                    expect(order.runningTotal).toBe(running);
                    // …and it is exactly what the signed struct names.
                    expect(order.commitment.runningTotal).toBe(order.runningTotal);
                    expect(order.commitment.payment).toBe(order.payment);
                    // The commitment alone carries the token and the payment:
                    // no clause of any order restates either.
                    expect(order.commitment.token).toBe(TOKEN);
                    for (const clause of order.agreement.clauses) {
                        expect(clause.data).not.toHaveProperty("token");
                        expect(clause.data).not.toHaveProperty("payment");
                    }
                }
                // The final order's total is the sum of ALL node payments.
                const total = payments.reduce((s, p) => s + p, 0n);
                expect(orders[orders.length - 1].runningTotal).toBe(total);
            }),
        );
    });

    it("every sub-order's topology leaf carries its parents' REAL order hashes", async () => {
        await fc.assert(
            fc.asyncProperty(chainArb, async ({ payments, parents }) => {
                const { orders } = await ordersOf(payments, parents);
                const hashOf = new Map(orders.map((o) => [o.nodeId, o.orderHash]));
                for (const order of orders) {
                    const i = Number(order.nodeId.slice(1));
                    expect(order.agreement.follows).toEqual(
                        parents[i].map((p) => hashOf.get(`n${p}`)),
                    );
                    // Same guarantee on this property too.
                    for (const clause of order.agreement.clauses) expect(clause.data).not.toHaveProperty("token");
                }
            }),
        );
    });
});

describe("resolveSubOrderPricing — replay invariant", () => {
    const node = { clauses: { [keyOf("figaro-commerce")]: {} } };

    it("fixed items: payment = unitPrice, billedQuantity = 1, exactly the published price", () => {
        fc.assert(
            fc.property(priceArb, addressArb, ({ price, decimals }, seller) => {
                const catalogs = [
                    { address: seller, items: [{ id: "i", name: "I", price, available: true }] },
                ] as unknown as PricingCatalog[];
                const p = resolveSubOrderPricing({
                    node,
                    seller,
                    sellerCatalogs: catalogs,
                    tokenDecimals: decimals,
                    specs: NO_SPECS,
                });
                expect(p.billedQuantity).toBe(1);
                expect(p.unitPrice).toBe(parseUnits(price, decimals));
                expect(p.payment).toBe(p.unitPrice * BigInt(p.billedQuantity));
                expect(p.issue).toBeUndefined();
            }),
        );
    });

    it("rate items: payment = unitPrice × billedQuantity, billed per STARTED unit", () => {
        const unitsArb = fc.integer({ min: 1, max: 100_000 }).map((v) => v / 100); // 0.01 … 1000.00
        fc.assert(
            fc.property(priceArb, addressArb, unitsArb, ({ price, decimals }, seller, units) => {
                const catalogs = [
                    {
                        address: seller,
                        items: [{
                            id: "i", name: "I", price, available: true,
                            pricingPolicy: "rate", rateUnit: "unit",
                            rateQuantitySource: "checkout-quantity",
                        }],
                    },
                ] as unknown as PricingCatalog[];
                const p = resolveSubOrderPricing({
                    node,
                    seller,
                    sellerCatalogs: catalogs,
                    tokenDecimals: decimals,
                    specs: NO_SPECS,
                    checkoutQuantity: units,
                });
                expect(p.billedQuantity).toBe(Math.max(1, Math.ceil(units)));
                expect(p.unitPrice).toBe(parseUnits(price, decimals));
                // The replay invariant: the committed line item reproduces the
                // signed payment with no reference back to the catalog.
                expect(p.payment).toBe(p.unitPrice * BigInt(p.billedQuantity));
            }),
        );
    });
});
