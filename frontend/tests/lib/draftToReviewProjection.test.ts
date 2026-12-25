/**
 * draftToReviewProjection.test.ts — the designer's draft → REVIEW projection.
 *
 * The review screen is the last thing a designer reads before an irreversible
 * anchor, so the terms it shows must be the terms in the bytes it sends. This
 * pins that: `projectSnapshotForReview` returns the composition of the SAME
 * process design `snapshotToProcessDesign` builds and publish serializes — same
 * clauses, same hash — keyed back onto the canvas's own order ids.
 *
 * The regression it guards: a review that read the composition its own way
 * showed every order as "No terms yet" while the draft, and the process design
 * publish would have anchored, carried the composed clauses.
 *
 * Orders are composed the way the canvas composes them (synthetic session →
 * root → sub-order, then the drawer's clause map), never hand-written.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { serializeProcessDesign } from "@figaro-protocol/sdk";
import { _primeRegisteredAgreement_TESTING_ONLY } from "@/lib/registries/useAgreementRegistry";
import { keyOf, pinSpec, primeClauseSpecs, authoredSpec } from "./primeClauseSpecs";
import { loadPinnedBesideFiles } from "../support/pinnedSpec";
import {
    projectSnapshotForReview,
    snapshotProcessDesignIdentity,
    snapshotToProcessDesign,
    processDesignComposedByAgreement,
    processDesignComposedClauses,
    unfilledProcessDesignClauses,
    processDesignClauseDefaults,
} from "@/lib/designer/draftToProcessDesign";
import { drawCanvas, snapshotOf, type DrawnCanvas } from "../support/designSnapshot";
import { deriveProcessDesignSlug } from "@/lib/shared/processDesign";
import type { DesignSnapshot } from "@/lib/designer/syntheticDesignStore";

/** The clauses the beta tester composed, by scope — the files the cache is
 *  primed from; every read below locates a clause by `keyOf(name)`. */
const ORDER_CLAUSES = ["figaro-schedule", "figaro-acceptance-criteria"] as const;
const PROCESS_DESIGN_CLAUSES = [
    "figaro-arbitration-kleros",
    "figaro-applicable-law",
    "figaro-utility-token",
] as const;
const COMMERCE = ["figaro-commerce"] as const;
const keys = (names: readonly string[]) => names.map((n) => keyOf(n));

/** The snapshot the canvas autosaves of a drawn root and sub-order
 *  (`drawCanvas()`) and a clause composition, under this file's words. */
function reviewDraft(
    drawn: DrawnCanvas,
    composition: Partial<Pick<DesignSnapshot, "clausesByOrderId" | "processDesignClauses" | "registeredByOrderId">> = {},
): DesignSnapshot {
    return snapshotOf(drawn, {
        slug: "process-design-draft-review",
        name: "Equipment hire",
        summary: "Hirer and owner, condition attested on return.",
        description: "A two-order composition drawn on the canvas.",
        ...composition,
    });
}

describe("projectSnapshotForReview — the review reads the bytes publish sends", () => {
    let drawn: DrawnCanvas;
    let composed: DesignSnapshot;

    beforeAll(async () => {
        await primeClauseSpecs([...ORDER_CLAUSES, ...PROCESS_DESIGN_CLAUSES, ...COMMERCE]);
        drawn = drawCanvas();
        composed = reviewDraft(drawn, {
            // What ticking a checkbox in the order drawer leaves behind: the
            // clause key is the selection; `{}` is a clause with no design fills.
            clausesByOrderId: {
                [drawn.orders[0].orderHash]: { [keyOf("figaro-schedule")]: {}, [keyOf("figaro-acceptance-criteria")]: {} },
                [drawn.orders[1].orderHash]: { [keyOf("figaro-acceptance-criteria")]: {} },
            },
            processDesignClauses: {
                // The forum clauses carry no design fill: the designer composes
                // them with no values and the buyer fills them at checkout.
                [keyOf("figaro-arbitration-kleros")]: {},
                [keyOf("figaro-applicable-law")]: {},
                [keyOf("figaro-utility-token")]: { token: "MOCK" },
            },
        });
    });

    it("projects each order's composed clauses — never an empty order the canvas holds terms for", () => {
        const review = projectSnapshotForReview(composed);
        expect(review.ok).toBe(true);
        if (!review.ok) return;

        // THE REGRESSION: both orders carry the clauses ticked in the drawer.
        expect(Object.keys(review.composedByOrderId[drawn.orders[0].orderHash]).sort())
            .toEqual(keys(ORDER_CLAUSES).sort());
        expect(Object.keys(review.composedByOrderId[drawn.orders[1].orderHash]))
            .toEqual([keyOf("figaro-acceptance-criteria")]);
        for (const order of drawn.orders) {
            expect(
                Object.keys(review.composedByOrderId[order.orderHash]).length,
                "an order the canvas composed terms on never reviews as empty",
            ).toBeGreaterThan(0);
        }
    });

    it("lists each order's picks by key, labeled by the spec's own name and version", () => {
        const review = projectSnapshotForReview(composed);
        if (!review.ok) throw new Error(review.error);
        const listed = (orderHash: string) => review.composedClausesByOrderId[orderHash]
            .map((c) => `${c.clauseId}#${c.version}`).sort();
        expect(listed(drawn.orders[0].orderHash)).toEqual(["figaro-acceptance-criteria#1", "figaro-schedule#1"]);
        expect(listed(drawn.orders[1].orderHash)).toEqual(["figaro-acceptance-criteria#1"]);
        // The same listing the /view path reads off a published process design.
        expect(processDesignComposedClauses(review.hydrated)["agreement-0"].map((c) => c.clauseKey).sort())
            .toEqual(keys(ORDER_CLAUSES).sort());
    });

    it("keys the projection by the CANVAS's order ids, not the process design's local labels", () => {
        const review = projectSnapshotForReview(composed);
        if (!review.ok) throw new Error(review.error);
        expect(Object.keys(review.composedByOrderId).sort())
            .toEqual(drawn.orders.map((o) => o.orderHash).sort());
        // The process design itself still speaks its own labels — the re-keying is
        // the projection's, so a review node finds its own composition.
        expect(review.processDesign.agreements.map((a) => a.id)).toEqual(["agreement-0", "agreement-1"]);
    });

    it("is the SAME BYTES publish anchors — one process design, one hash", () => {
        const review = projectSnapshotForReview(composed);
        if (!review.ok) throw new Error(review.error);
        const published = serializeProcessDesign(snapshotToProcessDesign(composed).processDesign);
        expect(review.processDesignHash).toBe(published.processDesignHash);
        expect(review.slug).toBe(deriveProcessDesignSlug(published.processDesignHash));
        // And the canvas's own identity readout agrees with the review's.
        expect(snapshotProcessDesignIdentity(composed).processDesignHash).toBe(review.processDesignHash);
    });

    it("carries the process-design-scoped terms and their design fills", () => {
        const review = projectSnapshotForReview(composed);
        if (!review.ok) throw new Error(review.error);
        for (const clauseKey of keys(PROCESS_DESIGN_CLAUSES)) {
            expect(review.processDesignClauses).toHaveProperty(clauseKey);
        }
        expect(review.processDesignClauses[keyOf("figaro-utility-token")]).toEqual({ token: "MOCK" });
        expect(review.processDesignClauses[keyOf("figaro-applicable-law")]).toEqual({});
    });

    it("moves the hash when a composed value moves — the gate is value-sensitive", () => {
        const first = projectSnapshotForReview(composed);
        const other = projectSnapshotForReview({
            ...composed,
            processDesignClauses: {
                ...composed.processDesignClauses,
                [keyOf("figaro-utility-token")]: { token: "0x0000000000000000000000000000000000000001" },
            },
        });
        if (!first.ok || !other.ok) throw new Error("both compositions build");
        expect(other.processDesignHash).not.toBe(first.processDesignHash);
    });

    it("reads a process design's composition the same way for a published process design", () => {
        const review = projectSnapshotForReview(composed);
        if (!review.ok) throw new Error(review.error);
        // The `/view` path reads the pinned bytes directly — keyed by the
        // process design's agreement ids.
        const byAgreement = processDesignComposedByAgreement(review.hydrated);
        expect(Object.keys(byAgreement)).toEqual(["agreement-0", "agreement-1"]);
        expect(Object.keys(byAgreement["agreement-0"]).sort()).toEqual(keys(ORDER_CLAUSES).sort());
    });
});

describe("projectSnapshotForReview — malformed and empty compositions", () => {
    let drawn: DrawnCanvas;

    beforeAll(async () => {
        await primeClauseSpecs([...ORDER_CLAUSES, ...PROCESS_DESIGN_CLAUSES, ...COMMERCE]);
        drawn = drawCanvas();
    });

    it("refuses, without throwing, when a process-design-scoped clause sits on an order", () => {
        const review = projectSnapshotForReview(reviewDraft(drawn, {
            clausesByOrderId: { [drawn.orders[0].orderHash]: { [keyOf("figaro-applicable-law")]: {} } },
        }));
        expect(review.ok).toBe(false);
        if (review.ok) return;
        expect(review.error).toContain("figaro-applicable-law");
    });

    it("refuses, without throwing, when an agreement-scoped clause sits at process design level", () => {
        const review = projectSnapshotForReview(reviewDraft(drawn, {
            processDesignClauses: { [keyOf("figaro-schedule")]: {} },
        }));
        expect(review.ok).toBe(false);
        if (review.ok) return;
        expect(review.error).toContain("figaro-schedule");
    });

    it("refuses, without throwing, a draft whose orders compose no clause", () => {
        const review = projectSnapshotForReview(reviewDraft(drawn));
        expect(review.ok).toBe(false);
        if (review.ok) return;
        expect(review.error).toMatch(/composes no clause/);
    });
});

// No clause is required, and the list of what a payment buys may sit in any
// clause under any field name: a stranger's itemized clause is composed as any
// clause is. The review classifies no clause by a field's name or shape
// (docs-site/site/protocol/clauses.mdx, the paragraph on `block.design.article`), so it
// names no order as lacking line items.
describe("projectSnapshotForReview — an order's line items are any clause's", () => {
    let drawn: DrawnCanvas;
    let itemized: `0x${string}`;

    beforeAll(async () => {
        await primeClauseSpecs([...ORDER_CLAUSES, ...PROCESS_DESIGN_CLAUSES, ...COMMERCE]);
        drawn = drawCanvas();
        const stranger = {
            clauseId: "a-strangers-itemized-bill",
            version: 1,
            title: "An itemized bill",
            description: "The articles an order covers, each with its count and its price.",
            fields: [{
                name: "articles",
                type: "array",
                required: true,
                minItems: 0,
                items: {
                    name: "article",
                    type: "object",
                    required: true,
                    fields: [
                        { name: "label", type: "string", required: true, minLength: 1 },
                        { name: "count", type: "integer", required: true, min: 1 },
                        { name: "price", type: "bigint", required: true, min: "0" },
                    ],
                },
            }],
            stages: {},
            block: {
                design: { article: "billing", scope: "agreement", nestsUnder: null, fills: [], composes: null },
                checkout: { catalogueFills: [], profileFills: [], catalogueMeasures: {} },
                runtime: { interaction: null },
            },
        };
        const pinned = pinSpec(stranger);
        await loadPinnedBesideFiles({ "mem://a-strangers-itemized-bill": pinned });
        itemized = pinned.clauseKey;
    });

    it("names no order of a draft whose orders compose a stranger's itemized clause under another field name", () => {
        const review = projectSnapshotForReview(reviewDraft(drawn, {
            clausesByOrderId: Object.fromEntries(drawn.orders.map((o) => [o.orderHash, { [itemized]: {} }])),
        }));
        if (!review.ok) throw new Error(review.error);
        // The review lists the stranger's clause under every order, with its title.
        for (const o of drawn.orders) {
            expect(review.composedClausesByOrderId[o.orderHash]).toEqual([
                expect.objectContaining({ clauseKey: itemized, title: expect.any(String) }),
            ]);
        }
    });

    it("names no order of a draft whose orders compose figaro-commerce, or no itemized clause at all", () => {
        const review = projectSnapshotForReview(reviewDraft(drawn, {
            clausesByOrderId: {
                [drawn.orders[0].orderHash]: { [keyOf("figaro-commerce")]: {} },
                [drawn.orders[1].orderHash]: { [keyOf("figaro-schedule")]: {} },
            },
        }));
        if (!review.ok) throw new Error(review.error);
        expect(review.composedClausesByOrderId[drawn.orders[0].orderHash].map((c) => c.clauseKey)).toEqual([keyOf("figaro-commerce")]);
        expect(review.composedClausesByOrderId[drawn.orders[1].orderHash].map((c) => c.clauseKey)).toEqual([keyOf("figaro-schedule")]);
    });
});

// A required process design clause left empty is named, and a filled one is not —
// the review's Confirm reads this list (beta r5: a utility-token pin
// published with no token).
describe("unfilledProcessDesignClauses", () => {
    beforeAll(async () => {
        await primeClauseSpecs([...PROCESS_DESIGN_CLAUSES, ...COMMERCE]);
    });

    it("names a selected term whose required design fill is empty", () => {
        const missing = unfilledProcessDesignClauses({ [keyOf("figaro-utility-token")]: {} });
        expect(missing).toEqual([
            { clauseKey: keyOf("figaro-utility-token"), clauseTitle: expect.any(String), fieldLabel: expect.any(String) },
        ]);
        expect(missing[0]!.fieldLabel.toLowerCase()).toContain("token");
    });

    it("is empty once the fill is present", () => {
        expect(unfilledProcessDesignClauses({
            [keyOf("figaro-utility-token")]: { token: "0x000000000000000000000000000000000000dEaD" },
        })).toEqual([]);
    });

    it("ignores a term with no required design fill, and an unknown clause", () => {
        expect(unfilledProcessDesignClauses({ [keyOf("figaro-commerce")]: {}, [`0x${"ee".repeat(32)}`]: {} })).toEqual([]);
    });
});

// Toggling a process design clause on starts from the spec's declared defaults, so a
// required fill with a default is filled from the first moment; one without
// a default stays for the designer.
describe("processDesignClauseDefaults", () => {
    it("seeds a required design fill from its declared default", async () => {
        // No protocol clause declares a default on a process-design-scoped design
        // fill (the forum clauses are the buyer's), so the exemplar is a
        // registered spec of its own: the kleros spec with the subcourt as a
        // defaulted design fill, under another id.
        const kleros = authoredSpec("figaro-arbitration-kleros") as {
            fields: Record<string, unknown>[]; block: { design: Record<string, unknown> };
        };
        const defaulted = {
            ...kleros,
            clauseId: "figaro-arbitration-defaulted",
            title: "A forum the designer pins, with a default",
            fields: kleros.fields.map((f) => (f.name === "klerosCourt" ? { ...f, default: "general" } : f)),
            block: { ...kleros.block, design: { ...kleros.block.design, fills: ["klerosCourt"] } },
        };
        const pinned = pinSpec(defaulted);
        const { clauseKey } = pinned;
        await loadPinnedBesideFiles({ "mem://arbitration-defaulted": pinned });
        const seeded = processDesignClauseDefaults(clauseKey);
        expect(seeded.klerosCourt).toBe("general");
        expect(unfilledProcessDesignClauses({ [clauseKey]: seeded })).toEqual([]);
    });

    it("seeds nothing for a buyer-filled clause — the forum clauses have no design fill", () => {
        expect(processDesignClauseDefaults(keyOf("figaro-arbitration-kleros"))).toEqual({});
        expect(processDesignClauseDefaults(keyOf("figaro-applicable-law"))).toEqual({});
    });

    it("leaves a fill with no default empty, and an unknown clause seeds nothing", () => {
        expect(processDesignClauseDefaults(keyOf("figaro-utility-token"))).not.toHaveProperty("token");
        expect(processDesignClauseDefaults(`0x${"ee".repeat(32)}`)).toEqual({});
    });
});
