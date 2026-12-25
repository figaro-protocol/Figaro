/**
 * deriveAgreementGroups reads each clause's spec by the KEY the process design
 * composed — never another spec of the same name. A stranger may register a
 * `figaro-consent` lookalike (version 99) under an article this reader has no
 * rule for (`mandatory`), with no designer fill; it is another key, and both
 * are ordinary clauses: each is listed, since the buyer signs it, and each is
 * fillable exactly when its own spec leaves the buyer a field.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buyerAuthoredFields, unfilledRequiredFills } from "@/lib/checkout/checkoutDerivations";
import {
    _resetClauseSpecCache_TESTING_ONLY,
    getClauseSpec,
} from "@/lib/shared/clauseSpecSource";
import { hydrateAuthored, pinSpec, authoredSpec } from "./primeClauseSpecs";
import { loadPinnedSpecs } from "../support/pinnedSpec";
import { groupsOf, rowOf } from "../support/agreementGroups";

const v1 = authoredSpec("figaro-consent");
const v99 = { ...v1, version: 99, block: { ...v1.block, design: { ...v1.block.design, article: "mandatory", fills: [] } } };
const SPEC_V1 = pinSpec(v1);
const V99 = pinSpec(v99);
const DOCUMENTS = { documents: [] };
const UNLOADED = `0x${"ee".repeat(32)}`;

const groupsFor = (authored: Record<string, unknown>) => groupsOf(hydrateAuthored(authored, { compose: false }));
const reviewed = (groups: ReturnType<typeof groupsFor>, key: string) =>
    groups.find((g) => g.key === key)?.clauses.map((c) => c.clauseKey) ?? [];

describe("deriveAgreementGroups — spec reads by key", () => {
    beforeAll(async () => {
        _resetClauseSpecCache_TESTING_ONLY();
        await loadPinnedSpecs(SPEC_V1, V99);
    });
    afterAll(() => _resetClauseSpecCache_TESTING_ONLY());

    it("two specs of one name are loaded as two keys", () => {
        expect(SPEC_V1.clauseKey).not.toBe(V99.clauseKey);
        expect(getClauseSpec(V99.clauseKey)?.hints?.article).toBe("mandatory");
    });

    it("keeps an agreement's consent clause in the review, with no field for the buyer", () => {
        const groups = groupsFor({ agreements: [{ id: "agreement-0", clauses: { [SPEC_V1.clauseKey]: DOCUMENTS } }] });
        expect(reviewed(groups, "agreement-0")).toEqual([SPEC_V1.clauseKey]);
        expect(rowOf(groups, "agreement-0", SPEC_V1.clauseKey)?.fillable).toBe(false);
    });

    it("reads the lookalike under the `mandatory` article as an ordinary clause, fillable by its own spec", () => {
        const groups = groupsFor({ agreements: [{ id: "agreement-0", clauses: { [V99.clauseKey]: DOCUMENTS } }] });
        expect(reviewed(groups, "agreement-0")).toEqual([V99.clauseKey]);
        expect(rowOf(groups, "agreement-0", V99.clauseKey)).toMatchObject({ fillable: true, data: DOCUMENTS });
        expect(rowOf(groups, "agreement-0", V99.clauseKey)?.fields.map((f) => f.name)).toEqual(["documents"]);
    });

    it("keeps a process-design-scoped consent clause in the process design clauses", () => {
        const groups = groupsFor({ processDesignClauses: { [SPEC_V1.clauseKey]: DOCUMENTS }, agreements: [{ id: "agreement-0", clauses: { [V99.clauseKey]: DOCUMENTS } }] });
        expect(reviewed(groups, "processDesign")).toEqual([SPEC_V1.clauseKey]);
        expect(rowOf(groups, "processDesign", SPEC_V1.clauseKey)?.fillable).toBe(false);
    });

    it("reads a process-design-scoped clause under the `mandatory` article as an ordinary process design clause", () => {
        const groups = groupsFor({
            processDesignClauses: { [V99.clauseKey]: DOCUMENTS },
            agreements: [{ id: "agreement-0", clauses: { [SPEC_V1.clauseKey]: DOCUMENTS } }],
        });
        expect(reviewed(groups, "processDesign")).toEqual([V99.clauseKey]);
        expect(rowOf(groups, "processDesign", V99.clauseKey)).toMatchObject({ fillable: true });
    });

    it("lists every clause the agreement carries, in the process design's order", () => {
        const groups = groupsFor({
            agreements: [{ id: "agreement-0", clauses: { [V99.clauseKey]: DOCUMENTS, [UNLOADED]: {} } }],
        });
        expect(reviewed(groups, "agreement-0")).toEqual([V99.clauseKey, UNLOADED]);
    });
});

/**
 * The buyer's form reads the same key. A lookalike of the same name that drops
 * the designer's fill and adds a required term (v50 here) changes neither the
 * fields the checkout offers for the process design's clause nor the terms the
 * place-order gate demands of it.
 */
describe("buyerAuthoredFields — the offered fields are the composed key's", () => {
    const v50 = {
        ...v1,
        version: 50,
        fields: [...v1.fields, { name: "witnessName", type: "string", required: true }],
        block: { ...v1.block, design: { ...v1.block.design, fills: [] } },
    };
    const SPEC_V50 = pinSpec(v50);
    beforeAll(async () => {
        _resetClauseSpecCache_TESTING_ONLY();
        await loadPinnedSpecs(SPEC_V1, SPEC_V50);
    });
    afterAll(() => _resetClauseSpecCache_TESTING_ONLY());

    it("both specs are loaded; the reads by key stay apart", () => {
        expect(getClauseSpec(SPEC_V50.clauseKey)?.version).toBe(50);
        expect(getClauseSpec(SPEC_V1.clauseKey)?.version).toBe(1);
        expect(buyerAuthoredFields(SPEC_V1.clauseKey)).toEqual([]);
        expect(buyerAuthoredFields(SPEC_V50.clauseKey).map((f) => f.name)).toEqual(["documents", "witnessName"]);
    });

    it("the original's clause offers no field and demands no term", () => {
        const groups = groupsFor({ agreements: [{ id: "agreement-0", clauses: { [SPEC_V1.clauseKey]: DOCUMENTS } }] });
        const row = groups.find((g) => g.key === "agreement-0")?.clauses[0];
        expect(row?.clauseKey).toBe(SPEC_V1.clauseKey);
        expect(row?.fillable).toBe(false);
        expect(unfilledRequiredFills(groups, {})).toEqual([]);
    });

    it("a clause composed under the lookalike's key offers and demands its own terms (its empty documents included)", () => {
        const groups = groupsFor({ agreements: [{ id: "agreement-0", clauses: { [SPEC_V50.clauseKey]: DOCUMENTS } }] });
        const row = groups.find((g) => g.key === "agreement-0")?.clauses[0];
        expect(row?.clauseKey).toBe(SPEC_V50.clauseKey);
        expect(row?.fillable).toBe(true);
        expect(unfilledRequiredFills(groups, {}).map((m) => `${m.clauseKey === SPEC_V50.clauseKey}:${m.fieldName}`))
            .toEqual(["true:documents", "true:witnessName"]);
    });
});
