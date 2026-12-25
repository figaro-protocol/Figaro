/**
 * What the dispatch race's tests draft from, and the checkout walk's tests
 * walk: a design of a root order and one raced sub-order, the buyer's checkout
 * of one coffee under a design, and what a candidate charges for the raced
 * order.
 */
import type { agreementHashOf, Hex, HydratedProcessDesign } from "@figaro-protocol/sdk";
import type { BoundProcessDesign } from "@/lib/registries/useMemberBoundProcessDesigns";
import { hydrateAuthored } from "../lib/primeClauseSpecs";
import { BUYER, SELLER, TOKEN } from "./parties";


/** A design of two orders: `agreement-0`, the root, composing `root`, and `agreement-1`, which follows it, composing `sub`. */
type Clauses = Parameters<typeof agreementHashOf>[0]["clauses"];

export function rootAndSubDesign(root: Clauses, sub: Clauses): HydratedProcessDesign {
    return hydrateAuthored({
        agreements: [
            { id: "agreement-0", clauses: root },
            { id: "agreement-1", clauses: sub, follows: ["agreement-0"] },
        ],
    }, { compose: false });
}

/** The buyer's checkout of one coffee, 1 unit of a 6-decimal token, under `design`, with the clause values `clauseFills` when a test has any. */
export function coffeeCheckout<F = undefined>(design: HydratedProcessDesign, clauseFills?: F) {
    return {
        buyer: BUYER as Hex,
        leadSellerAddress: SELLER as Hex,
        token: TOKEN as Hex,
        payment: 1_000_000n,
        lineItems: [{ itemId: "i1", name: "Coffee", quantity: 1, unitPrice: "1000000" }],
        processDesign: { slug: "process-design-race", name: "Race", hydratedProcessDesign: design, coSellerBindings: [] } as BoundProcessDesign,
        sellerCatalogs: [],
        tokenDecimals: 6,
        clauseFills,
    };
}

/** A race candidate's pricing: one unit of its one service at `price`. */
export const pricing = (price: bigint) => ({
    item: { id: "svc", name: "Service", description: "", price: price.toString(), available: true },
    payment: price,
    unitPrice: price,
    billedQuantity: 1,
}) as never;
