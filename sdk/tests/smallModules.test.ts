/**
 * The SDK modules no other test imported, each by its behavior: the parse
 * helpers member documents are read with (`documentParse.ts`), the reviver
 * that strips prototype keys from untrusted JSON (`safeJson.ts`), the order
 * topology math (`topology.ts`), the content address of a witness
 * (`derive/witnessContent.ts`) and the truth boundaries every projection
 * names (`derive/truth.ts`). Each expected value is written out, or computed
 * outside the module under test.
 */
import { describe, expect, it } from "vitest";
import { keccak256 } from "viem";
import { labelHash } from "./hex.js";
import { asAddress, asArrayOf, asBoolean, asClauseKey, asEnum, asOptionalAddress, asOptionalNumber, asOptionalString, asRecord, asString } from "../src/documentParse.js";
import { strippedKeyPath, strippingReviver } from "../src/safeJson.js";
import { depthsOverParents, topologicalOrder } from "../src/topology.js";
import { witnessContentCid, witnessContentCidBase32 } from "../src/derive/witnessContent.js";
import { TRUTH_BOUNDARY_GLOSS } from "../src/derive/truth.js";
import { projectProcessGraph, projectResolutionGraph } from "../src/derive/graphs.js";
import { projectValueFlow } from "../src/derive/composition.js";
import { extractOverlays } from "../src/derive/overlay.js";
import { marketShape } from "../src/derive/queries.js";

describe("documentParse — each helper refuses the wrong shape, naming the path", () => {
    it("reads the shapes it is given and names the path of the one it refuses", () => {
        expect(asRecord({ a: 1 }, "$.doc")).toEqual({ a: 1 });
        expect(() => asRecord([1], "$.doc")).toThrow("$.doc must be an object.");
        expect(asArrayOf(["x", "y"], "$.list", asString)).toEqual(["x", "y"]);
        expect(() => asArrayOf(["x", 2], "$.list", asString)).toThrow("$.list[1] must be a string.");
        expect(() => asArrayOf("x", "$.list", asString)).toThrow("$.list must be an array.");
        expect(asOptionalNumber(undefined, "$.n")).toBeUndefined();
        expect(() => asOptionalNumber(Number.NaN, "$.n")).toThrow("$.n must be a number.");
        expect(asEnum("pickup", new Set(["pickup", "delivery"]), "$.mode")).toBe("pickup");
        expect(() => asEnum("teleport", new Set(["pickup", "delivery"]), "$.mode")).toThrow("$.mode must be one of: pickup, delivery.");
    });

    it("an address is any 20-byte hex, of either case; a clause key is 32 bytes", () => {
        const lower = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
        expect(asAddress(lower, "$.a")).toBe(lower);
        expect(() => asAddress(`0x${"ab".repeat(19)}`, "$.a")).toThrow("$.a must be a 20-byte hex address.");
        expect(asClauseKey(`0x${"cd".repeat(32)}`, "$.k")).toBe(`0x${"cd".repeat(32)}`);
        expect(() => asClauseKey(`0x${"cd".repeat(20)}`, "$.k")).toThrow("$.k must be a 32-byte clause key.");
    });

    it("a boolean is true or false and nothing else; a number is no string, object, boolean or bigint", () => {
        expect(asBoolean(true, "$.b")).toBe(true);
        expect(asBoolean(false, "$.b")).toBe(false);
        for (const value of [1n, 1, "true", null, undefined]) expect(() => asBoolean(value, "$.b")).toThrow("$.b must be a boolean.");
        expect(asOptionalNumber(0, "$.n")).toBe(0);
        for (const value of ["5", {}, null, true, 5n]) expect(() => asOptionalNumber(value, "$.n")).toThrow("$.n must be a number.");
    });

    it("an optional value may be absent, and null is not absent", () => {
        expect(asOptionalString(undefined, "$.s")).toBeUndefined();
        expect(() => asOptionalString(null, "$.s")).toThrow("$.s must be a string.");
        expect(asOptionalAddress(undefined, "$.a")).toBeUndefined();
        expect(() => asOptionalAddress(null, "$.a")).toThrow("$.a must be a string.");
    });

    it("an address in mixed case with no valid checksum is still an address", () => {
        const mixed = "0x70997970C51812dc3a010c7d01b50e0d17dc79c8";
        expect(asAddress(mixed, "$.a")).toBe(mixed);
    });
});

describe("safeJson — untrusted JSON loses its prototype keys", () => {
    it("the reviver drops __proto__, constructor and prototype at any depth, and keeps the rest", () => {
        const parsed = JSON.parse('{"a":1,"__proto__":{"polluted":true},"b":{"constructor":{"x":1},"c":[{"prototype":2,"d":3}]}}', strippingReviver);
        expect(parsed).toEqual({ a: 1, b: { c: [{ d: 3 }] } });
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it("strippedKeyPath names the first such key, with its path, or null", () => {
        const raw = JSON.parse('{"fields":[{"name":"x"},{"name":"y","constructor":1}]}');
        expect(strippedKeyPath(raw)).toBe("$.fields[1].constructor");
        expect(strippedKeyPath(JSON.parse('{"__proto__":{}}'))).toBe("$.__proto__");
        expect(strippedKeyPath({ fields: [{ name: "x" }] })).toBeNull();
    });

    it("strippedKeyPath reads past a null, at the top or inside", () => {
        expect(strippedKeyPath(null)).toBeNull();
        expect(strippedKeyPath({ a: null, b: [null, { constructor: 1 }] })).toBe("$.b[1].constructor");
    });
});

describe("topology — order over parent edges", () => {
    // a ← b, a ← c, b,c ← d: a diamond, listed out of order.
    const parents: Record<string, string[]> = { a: [], b: ["a"], c: ["a"], d: ["b", "c"] };
    const of = (id: string) => parents[id] ?? [];

    it("a depth counts a parent in the set whatever its name's order, and no parent outside the set", () => {
        const named = (id: string) => (id === "b" ? ["z"] : ["outside"]);
        expect([...depthsOverParents(["b", "z"], named)]).toEqual([["z", 0], ["b", 1]]);
    });

    it("places every node after its parents, ready nodes in input order", () => {
        expect(topologicalOrder(["d", "c", "b", "a"], of, "throw")).toEqual(["a", "c", "b", "d"]);
        // A parent outside the set, and a self-parent, are ignored.
        expect(topologicalOrder(["x"], () => ["x", "outside"], "throw")).toEqual(["x"]);
    });

    it("throws on a cycle when asked, and degrades to input order when asked to break", () => {
        const cyclic = (id: string) => (id === "p" ? ["q"] : ["p"]);
        expect(() => topologicalOrder(["p", "q"], cyclic, "throw")).toThrow(/cycle/);
        expect(topologicalOrder(["r", "p", "q"], (id) => (id === "r" ? [] : cyclic(id)), "break")).toEqual(["r", "p", "q"]);
    });

    it("gives a root depth 0 and a child one more than its deepest parent", () => {
        expect(Object.fromEntries(depthsOverParents(["d", "c", "b", "a"], of))).toEqual({ a: 0, b: 1, c: 1, d: 2 });
        const chain = (id: string) => ({ y: ["x"], z: ["x", "y"] } as Record<string, string[]>)[id] ?? [];
        expect(Object.fromEntries(depthsOverParents(["x", "y", "z"], chain))).toEqual({ x: 0, y: 1, z: 2 });
    });
});

describe("witnessContent — the content address of a witness is its fingerprint", () => {
    // The fingerprint of the empty content, keccak256 of no bytes.
    const ref = "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470";

    it("is the CIDv1 of a raw block under a keccak-256 multihash, in base16 and in base32", () => {
        expect(keccak256("0x")).toBe(ref);
        // multibase "f", CID version 1, codec raw 0x55, multihash keccak-256
        // 0x1b, digest length 0x20, then the digest.
        expect(witnessContentCid(ref)).toBe(`f01551b20${ref.slice(2)}`);
        // The same bytes in base32, worked outside the SDK (RFC 4648, lower
        // case, no padding).
        expect(witnessContentCidBase32(ref)).toBe("bafkrwigf2jdadbxxem6je7t5wlomoa6a4ualmu6kqittw6723acf3bneoa");
        expect(witnessContentCid(ref.toUpperCase().replace("0X", "0x") as `0x${string}`)).toBe(`f01551b20${ref.slice(2)}`);
        expect(() => witnessContentCid("0x1234")).toThrow("not a bytes32 contentRef: 0x1234");
    });

    it("carries the last three bits of the fingerprint into the last base32 letter", () => {
        // Both worked outside the SDK (RFC 4648, lower case, no padding).
        expect(witnessContentCidBase32(`0x${"ff".repeat(32)}`)).toBe("bafkrwih777777777777777777777777777777777777777777777777774");
        expect(witnessContentCidBase32(`0x${"00".repeat(31)}07`)).toBe("bafkrwiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa4");
    });
});

describe("truth boundaries — every projection names one the gloss explains", () => {
    it("the gloss explains exactly the four boundaries, and each projection's boundary is one of them", () => {
        expect(Object.keys(TRUTH_BOUNDARY_GLOSS).sort()).toEqual(
            ["composition-derived", "institution-declared", "protocol-derived", "protocol-enforced"],
        );
        const empty = { orderCommitted: [], orderResolved: [], processResolved: [] };
        const process = projectProcessGraph(empty);
        const named = [
            process.boundary,
            projectResolutionGraph(empty).boundary,
            projectValueFlow(projectResolutionGraph(empty), [], []).boundary,
            marketShape(process, () => undefined).boundary,
            ...extractOverlays([{
                event: {
                    orderHash: `0x${"01".repeat(32)}`, processId: `0x${"02".repeat(32)}`, attester: `0x${"03".repeat(20)}`,
                    clauseId: labelHash("a clause nobody loaded"), stage: 0, contentRef: keccak256("0x"),
                    blockNumber: 1, transactionHash: null, universe: "direct",
                },
                content: null,
            }], { get: () => undefined, list: () => [] }).map((g) => g.boundary),
        ];
        expect(named).toEqual(["protocol-enforced", "protocol-enforced", "composition-derived", "protocol-derived", "protocol-derived"]);
        for (const boundary of named) expect(TRUTH_BOUNDARY_GLOSS[boundary].length).toBeGreaterThan(0);
    });

    it("a declaration's gloss ends with what stands behind it, and an attestation's with the buyer's decision", () => {
        expect(TRUTH_BOUNDARY_GLOSS["institution-declared"]).toMatch(/^the runtime encodes it, .*; what stands behind it is that both parties signed it into the agreement at commit; .* resolution histories\.$/);
        expect(TRUTH_BOUNDARY_GLOSS["protocol-derived"]).toMatch(/^the anchoring is on-chain .*; what stands behind a seller's attestation is the buyer's decision: .* resolution history\.$/);
    });
});
