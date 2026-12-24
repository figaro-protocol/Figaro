/**
 * What the dispatch race's tests draft from: a design of a root order and one
 * raced sub-order, and the buyer's checkout of one coffee under it.
 */
import { agreementHashOf, type Hex, type HydratedProcessDesign } from "@figaro-protocol/sdk";
import type { BoundAssembly } from "@/lib/registries/useMemberBoundAssemblies";

export const BUYER = "0x1111111111111111111111111111111111111111" as const;
export const LEAD = "0x2222222222222222222222222222222222222222" as const;
export const TOKEN = "0x3333333333333333333333333333333333333333" as const;

/** A design of two orders: `agreement-0`, the root, composing `root`, and `agreement-1`, which follows it, composing `sub`. */
type Clauses = Parameters<typeof agreementHashOf>[0]["clauses"];

export function rootAndSubDesign(root: Clauses, sub: Clauses): HydratedProcessDesign {
    const rootHash = agreementHashOf({ clauses: root });
    const subHash = agreementHashOf({ clauses: sub });
    return {
        assembly: {
            agreements: [
                { id: "agreement-0", agreementHash: rootHash, clauses: {}, follows: [] },
                { id: "agreement-1", agreementHash: subHash, clauses: {}, follows: ["agreement-0"] },
            ],
        },
        agreements: {
            [rootHash.toLowerCase() as Hex]: { clauses: root },
            [subHash.toLowerCase() as Hex]: { clauses: sub },
        },
    };
}

/** The buyer's checkout of one coffee, 1 unit of a 6-decimal token, under `design`, with the clause values `clauseFills`. */
export function coffeeCheckout<F>(design: HydratedProcessDesign, clauseFills: F) {
    return {
        buyer: BUYER as Hex,
        leadSellerAddress: LEAD as Hex,
        currency: TOKEN as Hex,
        payment: 1_000_000n,
        lineItems: [{ itemId: "i1", name: "Coffee", quantity: 1, unitPrice: "1000000" }],
        assembly: { slug: "asm-race", name: "Race", hydratedAssembly: design, coSellerBindings: [] } as BoundAssembly,
        sellerCatalogs: [],
        tokenDecimals: 6,
        clauseFills,
    };
}
