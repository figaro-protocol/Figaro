/**
 * The checkout walk over a clause that declares a composition with
 * composition fields. The fields are presentation (`block.checkout`): no
 * fingerprint reads them and the walk returns nothing from them into an
 * order. So the walk places every order, the root, a bound sub-order and an
 * unbound sub-order alike, and asks its caller for no composition step: a
 * clause spec cannot make the browser call a contract it names
 * (`docs/VERIFICATION_MAP.md` § 17.1, U-19). The clause is a stranger's,
 * built here, with an id, an interface and field names the repository has
 * never seen.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Hex, HydratedProcessDesign } from "@figaro-protocol/sdk";

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x0Dac9D673a37cEAfc220eb0B5646375A6Eb88cb5" }));

import { executeProcessDesignCheckout, type ProcessDesignCheckoutDeps } from "@/lib/checkout/processDesignCheckout";
import type { BoundProcessDesign } from "@/lib/registries/useMemberBoundProcessDesigns";
import { hydrateAuthored, keyOf, pinSpec, primeClauseSpecs } from "./primeClauseSpecs";
import { coffeeCheckout } from "../support/racedCheckout";
import { loadPinnedBesideFiles } from "../support/pinnedSpec";
import { bridgeEscrowClause } from "../support/bridgeEscrowClause";

const BOUND_SELLER = "0x5555555555555555555555555555555555555555" as const;
const PICKED_SELLER = "0x4444444444444444444444444444444444444444" as const;

// A stranger's clause that composes a contract under an interface no one in
// the repository has named, and asks for two composition inputs, one required.
const COMPOSING = bridgeEscrowClause();
// A second stranger's clause the lead seller binds a co-seller under.
const BINDING = pinSpec({
    clauseId: "zq-leg-binding-7",
    version: 1,
    title: "Leg binding",
    description: "A clause from outside the repository a seller binds a co-seller under.",
    fields: [],
    block: {
        design: { article: "zq-article", scope: "agreement", nestsUnder: null, fills: [] },
        checkout: { catalogueFills: [], profileFills: [] },
        runtime: { interaction: null },
    },
});

let hydrated: HydratedProcessDesign;

beforeAll(async () => {
    await primeClauseSpecs(["figaro-commerce"]);
    await loadPinnedBesideFiles({ "mem://composing": COMPOSING, "mem://binding": BINDING });
    hydrated = hydrateAuthored({
        agreements: [
            { id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {}, [COMPOSING.clauseKey]: {} } },
            { id: "agreement-1", clauses: { [COMPOSING.clauseKey]: {}, [BINDING.clauseKey]: {} }, follows: ["agreement-0"] },
            { id: "agreement-2", clauses: { [COMPOSING.clauseKey]: {} }, follows: ["agreement-0"] },
        ],
    }, { compose: false });
});

describe("the checkout walk over a declared composition", () => {
    it("places the root, the bound sub-order and the unbound sub-order, and reads no composition step from its caller", async () => {
        const signRoot = vi.fn(async () => ({}) as never);
        const signAndShare = vi.fn(async () => ({}) as never);
        const deps: ProcessDesignCheckoutDeps = { chainId: 31337, readResolveCap: async () => 10, signRoot, signAndShare };
        // Every capability the walk asks its caller for, by name.
        const asked = new Set<string>();
        const watched = new Proxy(deps, {
            get(target, key, receiver) {
                asked.add(String(key));
                return Reflect.get(target, key, receiver);
            },
        });
        await executeProcessDesignCheckout(
            {
                ...coffeeCheckout(hydrated),
                processDesign: {
                    slug: "process-design-zq",
                    name: "Stranger",
                    hydratedProcessDesign: hydrated,
                    coSellerBindings: [{ clauseKey: BINDING.clauseKey, addresses: [BOUND_SELLER] }],
                } as BoundProcessDesign,
                sellerCatalogs: [
                    { address: BOUND_SELLER, name: "Bound", items: [{ id: "leg", name: "Leg", price: "0.25", available: true }] },
                ] as never,
                salt: () => 7n,
                deadline: 4_000_000_000n,
                subOrderSelections: {
                    "agreement-2": { seller: PICKED_SELLER as Hex, price: "0.0005", item: { id: "svc", name: "Service" } },
                },
            },
            watched,
        );
        expect(signAndShare).toHaveBeenCalledTimes(2);
        expect(signRoot).toHaveBeenCalledTimes(1);
        const subSellers = signAndShare.mock.calls.map((call) => ((call as unknown[])[0] as { commitment: { seller: string } }).commitment.seller.toLowerCase());
        expect(subSellers.sort()).toEqual([PICKED_SELLER, BOUND_SELLER].sort());
        expect([...asked].filter((k) => !["chainId", "readResolveCap", "signRoot", "signAndShare", "prepareSignatures"].includes(k))).toEqual([]);
    });
});
