/**
 * assemblyToDraft.test.ts — the composition-assist import seam:
 * `parseAssemblyJson` (pasted-JSON soundness — every agreement binds
 * an agreement by key, every clause is named by its key) and the
 * hydrated-assembly→draft walk: each agreement keeps binding its registered
 * agreement, or — when its key is among `composeKeys` — carries that
 * agreement's clause keys into the draft for the designer to compose anew.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { canonicalize } from "@figaro-protocol/sdk";
import { hydrateAuthored, keyOf, primeClauseSpecs } from "./primeClauseSpecs";
import {
    assemblyToDraft,
    hydrateImportedAssembly,
    parseAssemblyJson,
} from "@/lib/designer/assemblyToDraft";
import { narrow } from "../../../test/fixtures/narrow";

/** A two-order assembly over the loaded commerce key, the second following the first. */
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

describe("parseAssemblyJson", () => {
    it("rejects text that is not JSON", () => {
        const r = parseAssemblyJson("not json {");
        expect(r.ok).toBe(false);
        expect(narrow(r, "ok", false).error).toMatch(/valid JSON/);
    });

    it("rejects JSON that is not a assembly-shaped object", () => {
        for (const bad of ['[]', '"a string"', '{}', '{"agreements": []}']) {
            const r = parseAssemblyJson(bad);
            expect(r.ok, `accepted: ${bad}`).toBe(false);
        }
    });

    it("rejects an agreement missing its id, agreement hash or clauses map", () => {
        const r = parseAssemblyJson(JSON.stringify({ agreements: [{ id: "agreement-0" }] }));
        expect(r.ok).toBe(false);
        expect(narrow(r, "ok", false).error).toMatch(/agreementHash/);
    });

    it("rejects a clause named by anything but its key — a name is no identity", () => {
        const { assembly } = hydrateAuthored(authoredOf());
        const entry = { ...assembly.agreements[0], clauses: { "figaro-commerce": {} } };
        const r = parseAssemblyJson(JSON.stringify({ agreements: [entry] }));
        expect(r.ok).toBe(false);
        expect(narrow(r, "ok", false).error).toMatch(/clause key/);
        const terms = parseAssemblyJson(JSON.stringify({ ...assembly, processClauses: { "some-term": {} } }));
        expect(terms.ok).toBe(false);
    });

    it("accepts a bare assembly, and the handoff bundle with its agreements", () => {
        const { assembly, agreements } = hydrateAuthored(authoredOf());
        const bare = parseAssemblyJson(JSON.stringify(assembly));
        expect(bare.ok).toBe(true);
        const parsedBare = narrow(bare, "ok", true);
        expect(parsedBare.assembly.agreements).toHaveLength(2);
        expect(parsedBare.agreements).toEqual({});
        const bundle = parseAssemblyJson(canonicalize({ assembly, agreements }));
        expect(bundle.ok).toBe(true);
        expect(Object.keys(narrow(bundle, "ok", true).agreements)).toEqual(Object.keys(agreements));
    });
});

describe("assemblyToDraft — the agreements carry", () => {
    it("binds each agreement's registered agreement by default", () => {
        const hydrated = hydrateAuthored(authoredOf());
        const draft = assemblyToDraft(hydrated, { slug: "assist-test" });
        expect(draft.registeredByOrderId).toEqual({
            "agreement-0": hydrated.assembly.agreements[0].agreementHash,
            "agreement-1": hydrated.assembly.agreements[1].agreementHash,
        });
        expect(draft.clausesByOrderId).toEqual({});
        expect(draft.orders).toHaveLength(2);
        // The canvas edges are each entry's own `follows`.
        expect(draft.orders.map((o) => o.follows ?? [])).toEqual([[], ["agreement-0"]]);
    });

    it("carries a agreement's clause keys into the draft when its key is to be composed anew", () => {
        const hydrated = hydrateAuthored(authoredOf());
        const key = hydrated.assembly.agreements[1].agreementHash.toLowerCase();
        const draft = assemblyToDraft(hydrated, { slug: "assist-test", composeKeys: new Set([key]) });
        expect(Object.keys(draft.clausesByOrderId?.["agreement-1"] ?? {}).sort())
            .toEqual([keyOf("figaro-commerce")]);
        expect(draft.registeredByOrderId).toBeUndefined();
        expect(draft).not.toHaveProperty("clauseVersionsByOrderId");
    });
});

describe("hydrateImportedAssembly", () => {
    it("says a pasted composition is refused, not unread, when a clause key stands in the design and in an agreement", async () => {
        const { assembly, agreements } = hydrateAuthored(authoredOf());
        // A hand-written design: the clause its agreements compose, written for the whole process design too.
        const overlapping = { ...assembly, processClauses: { [keyOf("figaro-commerce")]: {} } };
        const parsed = narrow(parseAssemblyJson(canonicalize({ assembly: overlapping, agreements })), "ok", true);
        const result = await hydrateImportedAssembly(parsed);
        expect(result).toEqual({
            error: expect.stringMatching(/^The pasted composition was not loaded: clause 0x[0-9a-f]{64} is composed for the whole process design and also in agreement agreement-0/i),
        });
    });
});
