/**
 * processDesignToDraft.test.ts — the composition-assist import seam:
 * `parseProcessDesignJson` (pasted-JSON soundness — every agreement binds
 * an agreement by key, every clause is named by its key) and the
 * hydrated-process-design→draft walk: each agreement keeps binding its registered
 * agreement, or — when its key is among `composeKeys` — carries that
 * agreement's clause keys into the draft for the designer to compose anew.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { canonicalize } from "@figaro-protocol/sdk";
import { hydrateAuthored, keyOf, primeClauseSpecs } from "./primeClauseSpecs";
import {
    processDesignToDraft,
    hydrateImportedProcessDesign,
    parseProcessDesignJson,
} from "@/lib/designer/processDesignToDraft";
import { narrow } from "../../../test/fixtures/narrow";

/** A two-order process design over the loaded commerce key, the second following the first. */
const authoredOf = () => ({
    name: "Assist round-trip",
    agreements: [
        {
            id: "agreement-0",
            clauses: { [keyOf("figaro-commerce")]: {} },
            follows: [],
        },
        {
            id: "agreement-1",
            clauses: { [keyOf("figaro-commerce")]: {} },
            follows: ["agreement-0"],
        },
    ],
});

beforeAll(async () => {
    await primeClauseSpecs(["figaro-commerce"]);
});

describe("parseProcessDesignJson", () => {
    it("rejects text that is not JSON", () => {
        const r = parseProcessDesignJson("not json {");
        expect(r.ok).toBe(false);
        expect(narrow(r, "ok", false).error).toMatch(/valid JSON/);
    });

    it("rejects JSON that is not a process-design-shaped object", () => {
        for (const bad of ['[]', '"a string"', '{}', '{"agreements": []}']) {
            const r = parseProcessDesignJson(bad);
            expect(r.ok, `accepted: ${bad}`).toBe(false);
        }
    });

    it("rejects an agreement missing its id, agreement hash or clauses map", () => {
        const r = parseProcessDesignJson(JSON.stringify({ agreements: [{ id: "agreement-0" }] }));
        expect(r.ok).toBe(false);
        expect(narrow(r, "ok", false).error).toMatch(/agreementHash/);
    });

    it("rejects a clause named by anything but its key — a name is no identity", () => {
        const { processDesign } = hydrateAuthored(authoredOf());
        const entry = { ...processDesign.agreements[0], clauses: { "figaro-commerce": {} } };
        const r = parseProcessDesignJson(JSON.stringify({ agreements: [entry] }));
        expect(r.ok).toBe(false);
        expect(narrow(r, "ok", false).error).toMatch(/clause key/);
        const terms = parseProcessDesignJson(JSON.stringify({ ...processDesign, processDesignClauses: { "some-term": {} } }));
        expect(terms.ok).toBe(false);
        const list = parseProcessDesignJson(JSON.stringify({ ...processDesign, processDesignClauses: [] }));
        expect(narrow(list, "ok", false).error).toMatch(/maps clause keys/);
    });

    it("accepts a bare process design, and the handoff bundle with its agreements", () => {
        const { processDesign, agreements } = hydrateAuthored(authoredOf());
        const bare = parseProcessDesignJson(JSON.stringify(processDesign));
        expect(bare.ok).toBe(true);
        const parsedBare = narrow(bare, "ok", true);
        expect(parsedBare.processDesign.agreements).toHaveLength(2);
        expect(parsedBare.agreements).toEqual({});
        const bundle = parseProcessDesignJson(canonicalize({ processDesign, agreements }));
        expect(bundle.ok).toBe(true);
        expect(Object.keys(narrow(bundle, "ok", true).agreements)).toEqual(Object.keys(agreements));
    });
});

describe("processDesignToDraft — the agreements carry", () => {
    it("binds each agreement's registered agreement by default", () => {
        const hydrated = hydrateAuthored(authoredOf());
        const draft = processDesignToDraft(hydrated, { slug: "assist-test" });
        expect(draft.registeredByOrderId).toEqual({
            "agreement-0": hydrated.processDesign.agreements[0].agreementHash,
            "agreement-1": hydrated.processDesign.agreements[1].agreementHash,
        });
        expect(draft.clausesByOrderId).toEqual({});
        expect(draft.orders).toHaveLength(2);
        // The canvas edges are each entry's own `follows`.
        expect(draft.orders.map((o) => o.follows ?? [])).toEqual([[], ["agreement-0"]]);
    });

    it("carries a agreement's clause keys into the draft when its key is to be composed anew", () => {
        const hydrated = hydrateAuthored(authoredOf());
        const key = hydrated.processDesign.agreements[1].agreementHash.toLowerCase();
        const draft = processDesignToDraft(hydrated, { slug: "assist-test", composeKeys: new Set([key]) });
        expect(Object.keys(draft.clausesByOrderId?.["agreement-1"] ?? {}).sort())
            .toEqual([keyOf("figaro-commerce")]);
        expect(draft.registeredByOrderId).toBeUndefined();
        expect(draft).not.toHaveProperty("clauseVersionsByOrderId");
    });
});

describe("hydrateImportedProcessDesign", () => {
    it("says a pasted composition is refused, not unread, when a clause key stands in the design and in an agreement", async () => {
        const { processDesign, agreements } = hydrateAuthored(authoredOf());
        // A hand-written design: the clause its agreements compose, written for the whole process design too.
        const overlapping = { ...processDesign, processDesignClauses: { [keyOf("figaro-commerce")]: {} } };
        const parsed = narrow(parseProcessDesignJson(canonicalize({ processDesign: overlapping, agreements })), "ok", true);
        const result = await hydrateImportedProcessDesign(parsed);
        expect(result).toEqual({
            error: expect.stringMatching(/^The pasted composition was not loaded: clause 0x[0-9a-f]{64} is composed for the whole process design and also in agreement agreement-0/i),
        });
    });
});
