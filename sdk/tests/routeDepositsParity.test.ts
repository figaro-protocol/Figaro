/**
 * `RouteDeposits` builds every order's `checkoutHash` on the chain
 * (`src/composability/Fingerprint.sol`). This test holds it to the SDK's.
 *
 * Two fixtures carry the comparison, one in each direction:
 *
 * - `test/fixtures/route-agreement-vectors.json`, from the SDK to Solidity:
 *   what a route of `agreements/reefer-carriage.json` fixes (the leaves of
 *   the clauses the route states and the provenance leaf, the keys of the
 *   clauses a shipper fills, the law and the forum among them, the hashes of
 *   one shipper's data). This test
 *   recomputes it from the repository's clauses and agreement, so a change
 *   to either fails here until the fixture is harvested again
 *   (`HARVEST_ROUTE_VECTORS=true`). `test/composability/route/Flow.t.sol`
 *   creates its route from it.
 * - `test/fixtures/route-order-vectors.json`, from Solidity to the SDK:
 *   every order that test's route made, harvested from the contract's
 *   events. For each, the SDK's `computeCheckoutHash` over the same
 *   agreement gives the contract's `checkoutHash`, and the sign gate
 *   (`validateCommitmentAgreement`) accepts the order against the two-leg
 *   process design it names. A second leg is held to the law and the forum
 *   of the leg it follows (`followedOrderIssues`).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Hex } from "viem";
import {
    computeCheckoutHash,
    computeClauseLeaf,
    computeProvenanceLeaf,
    hashClauseData,
    type Agreement,
} from "../src/agreement.js";
import { computeClauseKey } from "../src/discovery.js";
import { agreementHashOf, processDesignHashOf, resolveAuthoredClauseKeys } from "../src/process.js";
import { followedOrderIssues, parseProjectionHints, validateCommitmentAgreement } from "../src/projection.js";

const ROOT = path.resolve(__dirname, "..", "..");
const AGREEMENT_FIXTURE = path.join(ROOT, "test", "fixtures", "route-agreement-vectors.json");
const ORDER_FIXTURE = path.join(ROOT, "test", "fixtures", "route-order-vectors.json");
const read = (file: string) => JSON.parse(readFileSync(path.join(ROOT, file), "utf8"));

const specs = readdirSync(path.join(ROOT, "clauses")).filter((f) => f.endsWith(".json")).sort().map((f) => read(`clauses/${f}`));
const key: Record<string, Hex> = Object.fromEntries(specs.map((s) => [s.clauseId, computeClauseKey(s)]));
const authored = { list: () => specs.map((s) => ({ clauseId: s.clauseId, version: s.version, clauseKey: key[s.clauseId] })) };
const reefer = resolveAuthoredClauseKeys(read("agreements/reefer-carriage.json"), authored);
const agreementHash = agreementHashOf(reefer);

// A route of two legs, each `reefer-carriage`, the second following the first.
const design = {
    name: "Two-leg reefer route",
    processClauses: { [key["figaro-applicable-law"]]: {}, [key["figaro-arbitration-kleros"]]: {} },
    agreements: [
        { id: "agreement-0", agreementHash, clauses: {} },
        { id: "agreement-1", agreementHash, clauses: {}, follows: ["agreement-0"] },
    ],
};
const provenance = { agreementHash, processDesignHash: processDesignHashOf(design as never) };

// What the route fixes, and what the shipper fills. The law and the forum are
// the shipper's: it is the buyer of every order, and they are the buyer's choice.
const fixed: Record<string, Record<string, unknown>> = {
    "figaro-chain-of-custody": { custodyScheme: "sealed container" },
    "figaro-courier-process": {},
    "figaro-emissions": { standard: "ISO 14083" },
    "figaro-handoff": { handoff: ["face-to-face"] },
    "figaro-proximity-policy": { bands: ["contact-nfc"] },
};
const filled: Record<string, Record<string, unknown>> = {
    "figaro-cold-chain": { tempClass: "refrigerated", tempMinC: 2, tempMaxC: 8, recordingIntervalSeconds: 600 },
    "figaro-geolocation": { geocodeStandard: "geohash", origin: "u15pmu", destination: "u0m71j" },
    "figaro-applicable-law": { applicableLaw: "NL", forum: "Kleros" },
    "figaro-arbitration-kleros": { klerosCourt: "general" },
};
const entries = (o: Record<string, Record<string, unknown>>) => Object.entries(o).map(([k, data]) => ({ clause: key[k], data }));

const routeVectors = {
    commerceKey: key["figaro-commerce"],
    fixedLeaves: [...entries(fixed).map((c) => computeClauseLeaf(c as never)), computeProvenanceLeaf(agreementHash, provenance.processDesignHash)],
    keys: entries(filled).map((c) => c.clause),
    dataHashes: entries(filled).map((c) => hashClauseData(c as never)),
};

interface OrderVector {
    buyer: Hex; seller: Hex; token: Hex; itemId: string; name: string; units: string; price: string;
    payment: string; runningTotal: string; processId: Hex; salt: string; commitDeadline: string;
    checkoutHash: Hex; follows: Hex[];
}

describe("RouteDeposits and the SDK build the same agreement", () => {
    it("the agreement composes no clause the route leaves without a leaf", () => {
        const have = new Set([...Object.keys(fixed), ...Object.keys(filled), "figaro-commerce"].map((k) => key[k]));
        expect(Object.keys(reefer.clauses).filter((k) => !have.has(k as Hex))).toEqual([]);
    });

    it("the route's fixture is what the SDK computes from the repository's clauses and agreement", () => {
        const json = `${JSON.stringify(routeVectors, null, 2)}\n`;
        if (process.env.HARVEST_ROUTE_VECTORS === "true") writeFileSync(AGREEMENT_FIXTURE, json);
        expect(readFileSync(AGREEMENT_FIXTURE, "utf8")).toBe(json);
    });

    const recorded = JSON.parse(readFileSync(ORDER_FIXTURE, "utf8")) as Record<string, unknown>;
    const orders = Array.from({ length: Number(recorded.orderCount) }, (_, i) => recorded[`o${i}`] as OrderVector);
    const views = specs.map((s) => ({ ...s, clauseKey: key[s.clauseId], hints: parseProjectionHints(s) }));
    const source = { get: (k: string) => views.find((v) => v.clauseKey === k), list: () => views };

    it("reads every order the contract made", () => {
        expect(orders.length).toBeGreaterThan(0);
        // Both shapes: an order that opens a process, and one that follows the leg before.
        expect(orders.some((o) => o.follows.length === 0)).toBe(true);
        expect(orders.some((o) => o.follows.length === 1)).toBe(true);
    });

    const hydrated = { assembly: design, agreements: { [agreementHash.toLowerCase()]: reefer } };
    const agreementOf = (o: OrderVector, shipper = filled) => ({
        version: "a1", buyer: o.buyer, seller: o.seller, provenance, follows: o.follows,
        clauses: [
            ...entries(fixed), ...entries(shipper),
            { clause: key["figaro-commerce"], data: { lineItems: [{ itemId: o.itemId, name: o.name, quantity: Number(o.units), unitPrice: o.price }] } },
        ],
    } as unknown as Agreement);

    // One law and one forum for a process: a second leg is held to the leg it
    // follows (`followedOrderIssues`). The fixture lists a process's orders
    // leg after leg, so the order a leg follows is the one before it.
    describe("a leg carries the law and the forum of the leg it follows", () => {
        const second = orders.findIndex((o) => o.follows.length === 1);
        const [parent, leg] = [orders[second - 1]!, orders[second]!];
        const commitment = { processId: leg.processId } as never;
        const followed = [{ orderHash: leg.follows[0]!, processId: leg.processId, agreement: agreementOf(parent) }];
        const issues = (shipper: typeof filled) =>
            followedOrderIssues(agreementOf(leg, shipper), commitment, hydrated as never, followed).map((x) => `${x.clause}: ${x.message}`);

        it("passes with the shipper's one fill on both legs", () => {
            expect(parent.buyer).toBe(leg.buyer);
            expect(issues(filled)).toEqual([]);
        });

        it("refuses a second leg under another law", () => {
            const found = issues({ ...filled, "figaro-applicable-law": { applicableLaw: "FR", forum: "Kleros" } });
            expect(found).toHaveLength(1);
            expect(found[0]).toContain(key["figaro-applicable-law"]);
            expect(found[0]).toMatch(/carries other content for this clause/);
        });

        it("refuses a second leg before another forum or another court", () => {
            expect(issues({ ...filled, "figaro-applicable-law": { applicableLaw: "NL", forum: "ICC-arbitration" } })[0])
                .toContain(key["figaro-applicable-law"]);
            expect(issues({ ...filled, "figaro-arbitration-kleros": { klerosCourt: "blockchain-technical" } })[0])
                .toContain(key["figaro-arbitration-kleros"]);
        });

        it("leaves a clause of the leg's own agreement to each leg", () => {
            expect(issues({ ...filled, "figaro-geolocation": { geocodeStandard: "geohash", origin: "u0m71j", destination: "u0nd9h" } })).toEqual([]);
        });
    });

    for (const [i, o] of orders.entries()) {
        const agreement = agreementOf(o);

        it(`order ${i}: the contract's checkoutHash is the SDK's`, () => {
            expect(computeCheckoutHash(agreement)).toBe(o.checkoutHash);
        });

        it(`order ${i}: the sign gate accepts it against the process design it names`, () => {
            const commitment = {
                buyer: o.buyer, seller: o.seller, token: o.token, processId: o.processId, checkoutHash: o.checkoutHash,
                follows: o.follows, payment: BigInt(o.payment), runningTotal: BigInt(o.runningTotal),
                salt: BigInt(o.salt), commitDeadline: BigInt(o.commitDeadline),
            };
            const result = validateCommitmentAgreement(
                agreement, o.checkoutHash, source as never, commitment as never,
                hydrated as never,
            );
            expect(result.ok ? [] : result.issues.map((x) => `${x.path}: ${x.message}`)).toEqual([]);
        });
    }
});
