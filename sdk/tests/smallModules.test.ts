/**
 * The SDK modules no other test imported, each by its behavior: the parse
 * helpers member documents are read with (`documentParse.ts`), the reviver
 * that strips prototype keys from untrusted JSON (`safeJson.ts`), the order
 * topology math (`topology.ts`), the content address of a witness
 * (`derive/witnessContent.ts`), the wallet authentication of the hand-off
 * messages (`handoff/auth.ts`) and the truth boundaries every projection
 * names (`derive/truth.ts`). Each expected value is written out, or computed
 * outside the module under test.
 */
import { describe, expect, it } from "vitest";
import { keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { asAddress, asArrayOf, asClauseKey, asEnum, asOptionalNumber, asRecord, asString } from "../src/documentParse.js";
import { strippedKeyPath, strippingReviver } from "../src/safeJson.js";
import { depthsOverParents, topologicalOrder } from "../src/topology.js";
import { witnessContentCid, witnessContentCidBase32 } from "../src/derive/witnessContent.js";
import { ecdhAuthText, verifyEcdhMessageAuth } from "../src/handoff/auth.js";
import type { EcdhPubkeyMessage } from "../src/handoff/messages.js";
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
});

describe("topology — order over parent edges", () => {
    // a ← b, a ← c, b,c ← d: a diamond, listed out of order.
    const parents: Record<string, string[]> = { a: [], b: ["a"], c: ["a"], d: ["b", "c"] };
    const of = (id: string) => parents[id] ?? [];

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
});

describe("handoff auth — a ceremony message proves its sender", () => {
    const sender = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
    const other = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
    const pubKeyHex = `02${"11".repeat(32)}`;

    async function signed(signer = sender, body = pubKeyHex): Promise<EcdhPubkeyMessage> {
        return {
            type: "ECDH_PUBKEY", orderId: "order-7", pubKeyHex: body, senderAddress: sender.address,
            sig: await signer.signMessage({ message: ecdhAuthText("ECDH_PUBKEY", "order-7", pubKeyHex) }), ts: 1,
        };
    }

    it("binds the type, the order and the body in the text the wallet signs", () => {
        expect(ecdhAuthText("ECDH_PUBKEY", "order-7", "abc")).toBe("Figaro handoff auth v1\ntype: ECDH_PUBKEY\norder: order-7\nbody: abc");
    });

    it("accepts the sender's own signature, and refuses another signer, another body or another order", async () => {
        expect(await verifyEcdhMessageAuth(await signed())).toBe(true);
        expect(await verifyEcdhMessageAuth(await signed(other))).toBe(false);
        expect(await verifyEcdhMessageAuth({ ...(await signed()), pubKeyHex: `03${"11".repeat(32)}` })).toBe(false);
        expect(await verifyEcdhMessageAuth({ ...(await signed()), orderId: "order-8" })).toBe(false);
        expect(await verifyEcdhMessageAuth({ ...(await signed()), sig: "0x1234" })).toBe(false);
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
                    clauseId: keccak256(toHex("a clause nobody loaded")), stage: 0, contentRef: keccak256("0x"),
                    blockNumber: 1, transactionHash: null, universe: "direct",
                },
                content: null,
            }], { get: () => undefined, list: () => [] }).map((g) => g.boundary),
        ];
        expect(named).toEqual(["protocol-enforced", "protocol-enforced", "composition-derived", "protocol-derived", "protocol-derived"]);
        for (const boundary of named) expect(TRUTH_BOUNDARY_GLOSS[boundary].length).toBeGreaterThan(0);
    });
});
