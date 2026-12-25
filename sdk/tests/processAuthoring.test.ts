/**
 * The edges of `src/process.ts` that the composition tests do not reach: the
 * slug, a leaf's refusals, an entry's `follows`, and the authoring resolver's
 * refusals and pass-throughs.
 */
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import {
    agreementLeafBytes,
    computeProcessLeaf,
    deriveProcessDesignSlug,
    processDesignFollows,
    resolveAuthoredClauseKeys,
    type AuthoredSpecSet,
} from "../src/process.js";

const K1 = `0x${"11".repeat(32)}` as Hex;
const K2 = `0x${"22".repeat(32)}` as Hex;
const K3 = `0x${"33".repeat(32)}` as Hex;
const UPPER = `0x${"AB".repeat(32)}` as Hex;

const specs: AuthoredSpecSet = {
    list: () => [
        { clauseKey: K1, clauseId: "alpha", version: 1 },
        { clauseKey: K2, clauseId: "alpha", version: 2 },
        { clauseKey: K3, clauseId: "@odd", version: 1 },
    ],
};
const loose = (value: unknown) => value as never;
const resolved = (doc: unknown): unknown => resolveAuthoredClauseKeys(doc as object, specs);

describe("process design — slug and leaf", () => {
    it("derives the slug from the first eight bytes of the hash", () => {
        expect(deriveProcessDesignSlug(`0x${"0123456789abcdef".repeat(4)}`)).toBe("asm-0123456789abcdef");
    });

    it("refuses a leaf whose key or whose data hash is not 32 bytes, each alone", () => {
        const refusal = "a process design leaf takes a 32-byte key and a 32-byte data hash";
        expect(() => computeProcessLeaf("0x12", K1)).toThrow(refusal);
        expect(() => computeProcessLeaf(K1, "0x12")).toThrow(refusal);
        expect(computeProcessLeaf(K1, K2)).toMatch(/^0x[0-9a-f]{64}$/);
    });

    it("refuses a follows that is no list of labels", () => {
        const refusal = "entry 0 follows is not a list of entry labels";
        expect(() => agreementLeafBytes({ clauses: {}, follows: loose("") }, 0)).toThrow(refusal);
        expect(() => agreementLeafBytes({ clauses: {}, follows: loose([undefined]) }, 0)).toThrow(refusal);
        expect(() => agreementLeafBytes({ clauses: {}, follows: loose([1]) }, 0)).toThrow(refusal);
    });

    it("reads only the labels of a follows list", () => {
        expect(processDesignFollows({ follows: loose([1, null, undefined, true, "agreement-0"]) })).toEqual(["agreement-0"]);
    });
});

describe("authoring resolver — names", () => {
    it("passes a 32-byte key through in lowercase, with no spec loaded for it", () => {
        expect(resolved({ clauses: { [UPPER]: { a: 1 } } })).toStrictEqual({ clauses: { [UPPER.toLowerCase()]: { a: 1 } } });
    });

    it("reads a name that begins with @ as a name, never as a version", () => {
        expect(resolved({ clauses: { "@odd": {} } })).toStrictEqual({ clauses: { [K3]: {} } });
    });

    it("resolves name@version to that version alone", () => {
        expect(resolved({ clauses: { "alpha@1": {} } })).toStrictEqual({ clauses: { [K1]: {} } });
        expect(resolved({ clauses: { "alpha@2": {} } })).toStrictEqual({ clauses: { [K2]: {} } });
    });

    it("refuses a version that is no positive integer", () => {
        for (const name of ["alpha@x", "alpha@0", "alpha@01", "alpha@1.5", "alpha@"]) {
            expect(() => resolved({ clauses: { [name]: {} } })).toThrow('the version after "@" must be a positive integer');
        }
    });

    it("refuses two entries that resolve to one clause", () => {
        expect(() => resolved({ clauses: { "alpha@1": {}, [K1]: {} } })).toThrow(`clauses: two entries resolve to clause ${K1}`);
    });
});

describe("authoring resolver — documents", () => {
    it("returns a value that is no record as it is", () => {
        const list = [{ clauses: { "alpha@1": {} } }];
        expect(resolved(list)).toBe(list);
        expect(resolved("alpha")).toBe("alpha");
    });

    it("adds no key to a document that carries none of the rewritten ones", () => {
        expect(resolved({ name: "x" })).toStrictEqual({ name: "x" });
    });

    it("refuses either version map, each alone", () => {
        const refusal = "the document carries a version map";
        expect(() => resolved({ clauseVersions: {} })).toThrow(refusal);
        expect(() => resolved({ processDesignClauseVersions: {} })).toThrow(refusal);
    });

    it("copies a list entry that is no record unchanged", () => {
        expect(resolved({ agreements: ["x", null] })).toStrictEqual({ agreements: ["x", null] });
        expect(resolved({ processBindings: ["x", null] })).toStrictEqual({ processBindings: ["x", null] });
        expect(resolved({ items: ["x", null] })).toStrictEqual({ items: ["x", null] });
    });

    it("copies a co-seller binding with no clause name unchanged, and renames one that has it", () => {
        const doc = { processBindings: [{ coSellerBindings: ["x", null, { other: 1 }, { clauseId: 5 }, { clauseId: "alpha@2", n: 1 }] }] };
        expect(resolved(doc)).toStrictEqual({
            processBindings: [{ coSellerBindings: ["x", null, { other: 1 }, { clauseId: 5 }, { n: 1, clauseKey: K2 }] }],
        });
    });
});
