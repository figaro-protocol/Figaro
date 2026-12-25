/**
 * Every seller in a process must have bound the order's process design, so the
 * buyer's checkout offers no seller that has not: a dispatch-race or quote
 * candidate is drawn only from members whose profile binds the process design's
 * process design hash (`pricedRaceCandidates`), and a co-seller the lead
 * seller designates for a sub-order is used only when its own profile binds
 * it (`withBoundCoSellers`) — otherwise the race or the checkout would end
 * in a seller's refusal. Whether a member binds a process design is read from its
 * discovered profile (`bindsProcessDesign`).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { processDesignHashOf, type Hex, type HydratedProcessDesign } from "@figaro-protocol/sdk";
import { primeClauseSpecs, referenceProcessDesign, keyOf } from "./primeClauseSpecs";
import type { MemberCatalog } from "@/lib/registries/types";
import { bindsProcessDesign } from "@/lib/registries/memberListing";
import { withBoundCoSellers, type BoundProcessDesign } from "@/lib/registries/useMemberBoundProcessDesigns";
import { pricedRaceCandidates } from "@/lib/checkout/dispatchRace";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

const BUYER = ANVIL_ACCOUNTS[0] as Hex;
const LEAD = ANVIL_ACCOUNTS[1] as Hex;
const BOUND_A = ANVIL_ACCOUNTS[2] as Hex;
const BOUND_B = ANVIL_ACCOUNTS[3] as Hex;
const NOT_BINDING = ANVIL_ACCOUNTS[4] as Hex;
const OTHER_PROCESS_DESIGN = `0x${"77".repeat(32)}` as Hex;

let hydrated: HydratedProcessDesign;
let processDesignHash: Hex;

function catalog(address: Hex, price: string, boundTo: Hex[]): MemberCatalog {
    return {
        name: address.slice(0, 8),
        address,
        description: "",
        specialty: "",
        items: [{ id: "service", name: "Service", description: "Service", price, available: true }],
        processDesignBindings: boundTo.map((h, i) => ({ bindingId: `b-${i}`, subjectAddress: address, processDesignHash: h })),
    } as MemberCatalog;
}

function bound(designated: Hex[]): BoundProcessDesign {
    return {
        slug: "s",
        name: "n",
        hydratedProcessDesign: hydrated,
        coSellerBindings: [{ clauseKey: keyOf("figaro-courier-process"), addresses: designated }],
    };
}

/** The courier node — the sub-order carrying the courier-process clause. */
function courierNodeId(): string {
    const courierKey = keyOf("figaro-courier-process").toLowerCase();
    const node = hydrated.processDesign.agreements.find((a) =>
        Object.keys(hydrated.agreements[a.agreementHash.toLowerCase() as Hex]?.clauses ?? {})
            .some((k) => k.toLowerCase() === courierKey));
    if (!node) throw new Error("the reference process design composes no courier sub-order");
    return node.id;
}

describe("bindsProcessDesign — the member's discovered profile decides", () => {
    it("is true only for a member whose profile binds the process design hash, case-insensitively", () => {
        const h = `0x${"ab".repeat(32)}` as Hex;
        expect(bindsProcessDesign(catalog(BOUND_A, "1", [h]), h.toUpperCase().replace("0X", "0x") as Hex)).toBe(true);
        expect(bindsProcessDesign(catalog(BOUND_A, "1", [OTHER_PROCESS_DESIGN]), h)).toBe(false);
        expect(bindsProcessDesign({ processDesignBindings: undefined }, h)).toBe(false);
    });
});

describe("the buyer offers only sellers that bound the process design", () => {
    beforeAll(async () => {
        await primeClauseSpecs();
        hydrated = referenceProcessDesign("local-commerce.json");
        processDesignHash = processDesignHashOf(hydrated.processDesign);
    });

    it("a race draws its candidates only from members whose profiles bind the process design", () => {
        const sellerCatalogs = [
            catalog(LEAD, "5", [processDesignHash]),
            catalog(NOT_BINDING, "1", [OTHER_PROCESS_DESIGN]), // cheapest, but binds another process design: never raced
            catalog(BOUND_B, "3", [processDesignHash]),
            catalog(BOUND_A, "2", [OTHER_PROCESS_DESIGN, processDesignHash]),
        ];
        const candidates = pricedRaceCandidates({
            checkout: { buyer: BUYER, processDesign: bound([]), sellerCatalogs, tokenDecimals: 0 },
            racedNodeId: courierNodeId(),
        });
        expect(candidates.map((c) => c.address)).toEqual([BOUND_A, BOUND_B, LEAD]);
    });

    it("withBoundCoSellers keeps a designated co-seller only when its own profile binds the process design", () => {
        const sellerCatalogs = [
            catalog(NOT_BINDING, "1", [OTHER_PROCESS_DESIGN]),
            catalog(BOUND_A, "1", [processDesignHash]),
        ];
        const kept = withBoundCoSellers(bound([NOT_BINDING, BOUND_A]), sellerCatalogs);
        expect(kept.coSellerBindings).toEqual([{ clauseKey: keyOf("figaro-courier-process"), addresses: [BOUND_A] }]);
        // A designation none of whose wallets bound the process design is no
        // designation: the sub-order is left to the buyer's checkout choice.
        const none = withBoundCoSellers(bound([NOT_BINDING]), sellerCatalogs);
        expect(none.coSellerBindings).toEqual([]);
        // A designated wallet the discovered members do not include has no
        // profile to read a binding from.
        const absent = withBoundCoSellers(bound([BOUND_B]), sellerCatalogs);
        expect(absent.coSellerBindings).toEqual([]);
    });
});
