/**
 * The anchor functions — the only makers of `Anchored<T>`. Each returns the
 * document when its recomputed digest equals the chain's, and null when it
 * does not, when the document is malformed, or when it is the wrong kind.
 */

import { describe, it, expect } from "vitest";
import { concat, keccak256, numberToHex, toBytes, toHex } from "viem";
import {
    anchorAgreement,
    anchorAttestationContent,
    anchorClauseSpec,
    anchorRegisteredAgreement,
    anchorProcessDesign,
    deriveAnchored,
    hydrateProcessDesign,
} from "../src/anchored.js";
import {
    PROVENANCE_LEAF_KEY,
    TOPOLOGY_LEAF_DOMAIN,
    canonicalContentHash,
    canonicalize,
    computeCheckoutHash,
    provenanceContentRef,
    topologyContentRef,
    type Agreement,
} from "../src/agreement.js";
import { computeClauseKey } from "../src/discovery.js";
import { PROCESS_DESIGN_CLAUSES_LEAF_KEY, ProcessDesignRefusedError, agreementHashOf, processDesignHashOf, type ProcessDesign } from "../src/process.js";
import { keyOf, rawSpecOf } from "./specFixtures.js";
import { ANVIL_ACCOUNTS } from "../../test/fixtures/anvilAccounts.js";

const OTHER = `0x${"11".repeat(32)}` as const;

const spec = { clauseId: "test-anchor", version: 1, title: "T", description: "D", fields: [] };

const composed = { name: "Editorial", clauses: { [keyOf("figaro-commerce")]: {} } };

const processDesign: ProcessDesign = {
    name: "Editorial",
    agreements: [{ id: "agreement-0", agreementHash: agreementHashOf(composed), clauses: {}, follows: [] }],
};

const agreement: Agreement = {
    version: "a1",
    buyer: ANVIL_ACCOUNTS[0],
    seller: ANVIL_ACCOUNTS[1],
    clauses: [{ clause: keyOf("figaro-modalities"), data: { modality: "pickup" } }],
};

describe("anchorClauseSpec", () => {
    // The key is keccak256 of the canonical bytes of the spec without its
    // top-level `block`: the reader parses what it fetched, drops `block`,
    // canonicalizes and hashes.
    const pinned = canonicalize(spec);
    const key = keccak256(toBytes(pinned));

    it("returns the spec parsed from bytes whose protocol half its key names (text or bytes)", () => {
        expect(anchorClauseSpec(pinned, key)).toEqual(spec);
        expect(anchorClauseSpec(toBytes(pinned), key)).toEqual(spec);
        expect(key).toBe(computeClauseKey(spec));
    });
    it("matches the key in any letter case", () => {
        expect(anchorClauseSpec(pinned, key.toUpperCase().replace("0X", "0x"))).toEqual(spec);
    });
    it("reads the parsed document, so the same spec in another byte form verifies", () => {
        expect(anchorClauseSpec(JSON.stringify(spec, null, 2), key)).toEqual(spec);
    });
    it("verifies a spec whose `block` differs from the designer's, and returns the block it fetched", () => {
        const designed = { ...rawSpecOf("figaro-geolocation") };
        const designedKey = computeClauseKey(designed);
        const restyled = structuredClone(designed) as Record<string, any>;
        restyled.block.design.article = "another-article";
        restyled.block.runtime.interaction = null;
        const anchored = anchorClauseSpec(canonicalize(restyled), designedKey);
        expect(anchored).toEqual(restyled);
        const bare = { ...designed };
        delete bare.block;
        expect(anchorClauseSpec(canonicalize(bare), designedKey)).toEqual(bare);
    });
    it("refuses a spec whose `fields` differ, and any other top-level change", () => {
        const designed = rawSpecOf("figaro-geolocation");
        const designedKey = computeClauseKey(designed);
        const changed = structuredClone(designed) as Record<string, any>;
        changed.fields[1].type = "integer";
        expect(anchorClauseSpec(canonicalize(changed), designedKey)).toBeNull();
        expect(anchorClauseSpec(canonicalize({ ...spec, title: "Changed" }), key)).toBeNull();
    });
    it("refuses bytes under another key, and bytes that are not JSON", () => {
        expect(anchorClauseSpec(pinned, OTHER)).toBeNull();
        expect(anchorClauseSpec("not json", keccak256(toBytes("not json")))).toBeNull();
    });
    it("strips prototype-pollution keys from what it parses, before it hashes", () => {
        const hostile = '{"__proto__":{"polluted":true},"clauseId":"x"}';
        const parsed = anchorClauseSpec(hostile, computeClauseKey({ clauseId: "x" })) as Record<string, unknown>;
        expect(parsed).toEqual({ clauseId: "x" });
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });
});

describe("anchorProcessDesign", () => {
    it("returns the process design its process design hash names, editorial prose aside", () => {
        const hash = processDesignHashOf(processDesign);
        expect(anchorProcessDesign(processDesign, hash)).toBe(processDesign);
        const renamed = { ...processDesign, name: "Renamed" };
        expect(anchorProcessDesign(renamed, hash)).toBe(renamed);
    });
    it("keeps the designer's image and its words, and the hash is the one without them", () => {
        const pictured = { ...processDesign, imageURI: "ipfs://bafyimage", imageAlt: "A harbor at dawn" };
        expect(processDesignHashOf(pictured)).toBe(processDesignHashOf(processDesign));
        const anchored = anchorProcessDesign(pictured, processDesignHashOf(processDesign));
        expect(anchored?.imageURI).toBe("ipfs://bafyimage");
        expect(anchored?.imageAlt).toBe("A harbor at dawn");
        const bare = anchorProcessDesign(processDesign, processDesignHashOf(processDesign));
        expect(bare).not.toBeNull();
        expect(bare?.imageURI).toBeUndefined();
        expect(bare?.imageAlt).toBeUndefined();
    });
    it("refuses a changed composition", () => {
        const changed = { ...processDesign, agreements: [{ ...processDesign.agreements[0], follows: ["agreement-1"] }] };
        expect(anchorProcessDesign(changed, processDesignHashOf(processDesign))).toBeNull();
    });
    it("refuses an agreement whose key is malformed or reserved", () => {
        for (const agreementHash of ["0x1234", PROVENANCE_LEAF_KEY, PROCESS_DESIGN_CLAUSES_LEAF_KEY]) {
            expect(anchorProcessDesign({ agreements: [{ id: "agreement-0", agreementHash, clauses: {} }] }, OTHER)).toBeNull();
        }
    });
    it("refuses a document that is not a process design", () => {
        expect(anchorProcessDesign({ name: "no agreements" }, OTHER)).toBeNull();
        expect(anchorProcessDesign("text", OTHER)).toBeNull();
        expect(anchorProcessDesign(null, OTHER)).toBeNull();
    });
});

describe("anchorRegisteredAgreement", () => {
    const key = agreementHashOf(composed);

    it("returns the document whose { clauses } subset hashes to the key — parsed, bytes, or text", () => {
        expect(anchorRegisteredAgreement(composed, key)).toBe(composed);
        expect(anchorRegisteredAgreement(JSON.stringify(composed), key)).toEqual(composed);
        expect(anchorRegisteredAgreement(toBytes(JSON.stringify(composed, null, 2)), key)).toEqual(composed);
        // Editorial prose is outside the key.
        expect(anchorRegisteredAgreement({ ...composed, name: "Renamed" }, key)).toEqual({ ...composed, name: "Renamed" });
    });
    it("refuses a document whose bytes do not hash to its key", () => {
        const changed = { clauses: { ...composed.clauses, [keyOf("figaro-handoff")]: {} } };
        expect(anchorRegisteredAgreement(changed, key)).toBeNull();
        expect(anchorRegisteredAgreement(JSON.stringify(changed), key)).toBeNull();
        expect(anchorRegisteredAgreement(composed, OTHER)).toBeNull();
    });
    it("refuses what is not a agreement, and a reserved key", () => {
        for (const bad of [null, "not json", { name: "no clauses" }, { clauses: [] }, [composed]]) {
            expect(anchorRegisteredAgreement(bad, key)).toBeNull();
        }
        expect(anchorRegisteredAgreement(composed, "0x1234")).toBeNull();
        expect(anchorRegisteredAgreement(composed, PROVENANCE_LEAF_KEY)).toBeNull();
        expect(anchorRegisteredAgreement(composed, PROCESS_DESIGN_CLAUSES_LEAF_KEY)).toBeNull();
    });
    it("strips prototype-pollution keys from what it parses", () => {
        const hostile = `{"__proto__":{"polluted":true},"clauses":${JSON.stringify(composed.clauses)}}`;
        expect(anchorRegisteredAgreement(hostile, key)).toEqual({ clauses: composed.clauses });
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });
});

describe("hydrateProcessDesign", () => {
    const key = agreementHashOf(composed);
    const two: ProcessDesign = {
        agreements: [
            processDesign.agreements[0],
            { id: "agreement-1", agreementHash: key, clauses: {}, follows: ["agreement-0"] },
        ],
    };

    it("reads each distinct agreement's agreement once and verifies it against its key", async () => {
        const reads: string[] = [];
        const hydrated = await hydrateProcessDesign(two, async (k) => { reads.push(k); return JSON.stringify(composed); });
        expect(reads).toEqual([key]);
        expect(hydrated?.processDesign).toBe(two);
        expect(hydrated?.agreements[key.toLowerCase() as `0x${string}`]).toEqual(composed);
    });

    it("is absence when any agreement's document is unread, throws, or does not hash to its key", async () => {
        expect(await hydrateProcessDesign(two, async () => null)).toBeNull();
        expect(await hydrateProcessDesign(two, async () => { throw new Error("gateway down"); })).toBeNull();
        expect(await hydrateProcessDesign(two, async () => ({ clauses: { [keyOf("figaro-handoff")]: {} } }))).toBeNull();
    });
});

describe("hydrateProcessDesign: a clause key stands at one level", () => {
    // Clauses are assembled into an agreement and agreements into a process
    // design. The builders refuse a key at both levels; a hand-written design,
    // or one binding an agreement somebody else registered, can still carry it.
    const PIN = keyOf("figaro-utility-token");
    const T1 = ANVIL_ACCOUNTS[2];
    const T2 = ANVIL_ACCOUNTS[3];
    const upper = (key: string) => `0x${key.slice(2).toUpperCase()}` as `0x${string}`;
    const over = (
        registered: { clauses: Record<string, Record<string, unknown>> },
        designKey: `0x${string}` = PIN,
        fills: Record<string, Record<string, unknown>> = {},
    ): { design: ProcessDesign; read: () => Promise<unknown> } => ({
        design: {
            processDesignClauses: { [designKey]: { token: T1 } },
            agreements: [{ id: "agreement-0", agreementHash: agreementHashOf(registered), clauses: fills, follows: [] }],
        },
        read: async () => registered,
    });
    const refusal = (registered: { clauses: Record<string, Record<string, unknown>> }) =>
        new RegExp(`clause ${PIN}.*agreement-0.*${agreementHashOf(registered)}`, "i");

    it("refuses a design that pins one token and binds an agreement pinning another", async () => {
        const registered = { clauses: { [keyOf("figaro-commerce")]: {}, [PIN]: { token: T2 } } };
        const { design, read } = over(registered);
        await expect(hydrateProcessDesign(design, read)).rejects.toThrow(refusal(registered));
        // A refusal, told apart from a design that could not be read.
        await expect(hydrateProcessDesign(design, read)).rejects.toBeInstanceOf(ProcessDesignRefusedError);
    });

    it("refuses, as a refusal, a design whose entry fills a clause its agreement does not compose", async () => {
        const registered = { clauses: { [keyOf("figaro-commerce")]: {} } };
        const { design, read } = over(registered, PIN, { [keyOf("figaro-handoff")]: { x: 1 } });
        await expect(hydrateProcessDesign(design, read)).rejects.toThrow(/does not compose/);
        await expect(hydrateProcessDesign(design, read)).rejects.toBeInstanceOf(ProcessDesignRefusedError);
    });

    it("refuses it when the agreement composes the clause with no value, and when the entry fills it", async () => {
        const registered = { clauses: { [PIN]: {} } };
        const bare = over(registered);
        await expect(hydrateProcessDesign(bare.design, bare.read)).rejects.toThrow(refusal(registered));
        const filled = over(registered, PIN, { [PIN]: { token: T2 } });
        await expect(hydrateProcessDesign(filled.design, filled.read)).rejects.toThrow(refusal(registered));
    });

    it("refuses it when the two keys differ only in letter case", async () => {
        const registered = { clauses: { [PIN]: { token: T2 } } };
        const { design, read } = over(registered, upper(PIN));
        await expect(hydrateProcessDesign(design, read)).rejects.toThrow(refusal(registered));
        const shouted = { clauses: { [upper(PIN)]: { token: T2 } } };
        const lower = over(shouted);
        await expect(hydrateProcessDesign(lower.design, lower.read)).rejects.toThrow(refusal(shouted));
    });

    it("hydrates a design whose pin stands for the whole design only", async () => {
        const { design, read } = over(composed);
        expect((await hydrateProcessDesign(design, read))?.processDesign).toBe(design);
    });
});

describe("anchorAgreement", () => {
    it("returns the agreement its hash names", () => {
        expect(anchorAgreement(agreement, computeCheckoutHash(agreement))).toBe(agreement);
    });
    it("refuses a changed clause", () => {
        const changed = { ...agreement, clauses: [{ ...agreement.clauses[0]!, data: { modality: "delivery" } }] };
        expect(anchorAgreement(changed, computeCheckoutHash(agreement))).toBeNull();
    });
    it("refuses an agreement whose clauses do not hash", () => {
        const duplicated = { ...agreement, clauses: [agreement.clauses[0]!, agreement.clauses[0]!] };
        expect(anchorAgreement(duplicated, OTHER)).toBeNull();
        expect(anchorAgreement({ clauses: "none" }, OTHER)).toBeNull();
        expect(anchorAgreement(null, OTHER)).toBeNull();
    });
    it("accepts the provenance leaf as two 32-byte keys under the hash, and refuses anything else there", () => {
        const P = { agreementHash: `0x${"33".repeat(32)}`, processDesignHash: `0x${"22".repeat(32)}` } as const;
        const named = { ...agreement, provenance: P };
        const root = computeCheckoutHash(named);
        expect(anchorAgreement(named, root)).toBe(named);
        // Dropping or changing either key changes the root.
        expect(anchorAgreement(agreement, root)).toBeNull();
        expect(anchorAgreement({ ...named, provenance: { ...P, processDesignHash: OTHER } }, root)).toBeNull();
        expect(anchorAgreement({ ...named, provenance: { ...P, agreementHash: OTHER } }, root)).toBeNull();
        // A provenance that is not two 32-byte hex keys is not the agreement format.
        for (const bad of [P.processDesignHash, "0x1234", 7, null, { processDesignHash: P.processDesignHash }, { ...P, agreementHash: "0x12" }]) {
            expect(anchorAgreement({ ...named, provenance: bad }, root)).toBeNull();
        }
    });
    it("refuses withheld entries that stand in for the provenance and topology leaves", () => {
        // The forgery: the real root, no `provenance` and no `follows`, and two
        // withheld "clauses" under the reserved keys that rebuild those leaves.
        const P = { agreementHash: `0x${"33".repeat(32)}`, processDesignHash: `0x${"22".repeat(32)}` } as Hex32Pair;
        const follows = [`0x${"a1".repeat(32)}`, `0x${"b2".repeat(32)}`] as `0x${string}`[];
        const real: Agreement = { ...agreement, provenance: P, follows };
        const root = computeCheckoutHash(real);
        expect(anchorAgreement(real, root)).toBe(real);
        const topology = { clause: TOPOLOGY_LEAF_DOMAIN, dataHash: concat([numberToHex(follows.length, { size: 32 }), topologyContentRef(follows)]) };
        const provenanceWithheld = { clause: PROVENANCE_LEAF_KEY, dataHash: provenanceContentRef(P.agreementHash, P.processDesignHash) };
        const provenanceInPlain = { clause: PROVENANCE_LEAF_KEY, data: { agreementHash: P.agreementHash, processDesignHash: P.processDesignHash } };
        const { provenance: _p, follows: _f, ...bareReal } = real;
        for (const clauses of [
            [...agreement.clauses, topology, provenanceWithheld],
            [...agreement.clauses, topology, provenanceInPlain],
        ]) {
            expect(anchorAgreement({ ...bareReal, clauses }, root)).toBeNull();
        }
        // Each reserved key is refused alone, under a hash of the right length too.
        expect(() => computeCheckoutHash({ ...agreement, provenance: P, clauses: [...agreement.clauses, { clause: TOPOLOGY_LEAF_DOMAIN, dataHash: OTHER }] })).toThrow(/reserved/);
        expect(() => computeCheckoutHash({ ...agreement, follows, clauses: [...agreement.clauses, provenanceWithheld] })).toThrow(/reserved/);
        expect(() => computeCheckoutHash({ ...agreement, clauses: [...agreement.clauses, { clause: PROVENANCE_LEAF_KEY.toUpperCase().replace("0X", "0x") as `0x${string}`, dataHash: OTHER }] })).toThrow(/reserved/);
    });
});

type Hex32Pair = { agreementHash: `0x${string}`; processDesignHash: `0x${string}` };

describe("anchorAttestationContent", () => {
    it("returns the bytes their contentRef names", () => {
        const content = toHex("a temperature record");
        expect(anchorAttestationContent(content, keccak256(content))).toBe(content);
    });
    it("refuses other bytes", () => {
        expect(anchorAttestationContent(toHex("other"), keccak256(toHex("a temperature record")))).toBeNull();
    });
});

describe("deriveAnchored", () => {
    it("carries what is read out of an anchored document", () => {
        const anchored = anchorClauseSpec(canonicalize(spec), canonicalContentHash(spec))!;
        expect(deriveAnchored(anchored, (d) => (d as typeof spec).title)).toBe("T");
    });
    it("lets a rejecting parse throw", () => {
        const anchored = anchorClauseSpec(canonicalize(spec), canonicalContentHash(spec))!;
        expect(() => deriveAnchored(anchored, () => { throw new Error("not a clause"); })).toThrow("not a clause");
    });
});

describe("the anchor functions — the edges of each check", () => {
    const ZERO = `0x${"00".repeat(32)}`;
    /** Bytes that are no UTF-8: a JSON document with the byte 0xff inside a
     *  string. A decoder that is not strict reads the byte as U+FFFD. */
    const notUtf8 = (before: string, after: string) => new Uint8Array([...toBytes(before), 0xff, ...toBytes(after)]);

    it("refuses bytes that are no UTF-8, under the key of what a lenient decoder would read", () => {
        const lenientSpec = { clauseId: "x\ufffd" };
        expect(anchorClauseSpec(notUtf8('{"clauseId":"x', '"}'), computeClauseKey(lenientSpec))).toBeNull();
        const clauses = JSON.stringify(composed.clauses);
        const lenientAgreement = { name: "n\ufffd", clauses: composed.clauses };
        expect(agreementHashOf(lenientAgreement)).toBe(agreementHashOf(composed));
        expect(anchorRegisteredAgreement(notUtf8('{"name":"n', `","clauses":${clauses}}`), agreementHashOf(composed))).toBeNull();
    });

    it("a registered agreement's clauses are an object: a list, a text, a number or a truth value is refused under the hash it would give", () => {
        expect(agreementHashOf({ clauses: {} })).toBe(ZERO);
        for (const clauses of [[], "", 7, true]) {
            expect(agreementHashOf({ clauses } as never)).toBe(ZERO);
            expect(anchorRegisteredAgreement({ clauses }, ZERO)).toBeNull();
        }
    });

    it("a registered agreement is a plain object: nothing, a list or a function that carries clauses is refused", () => {
        const key = agreementHashOf(composed);
        expect(anchorRegisteredAgreement(undefined, key)).toBeNull();
        expect(anchorRegisteredAgreement(Object.assign([], { clauses: composed.clauses }), key)).toBeNull();
        expect(anchorRegisteredAgreement(Object.assign(() => 0, { clauses: composed.clauses }), key)).toBeNull();
    });

    it("a registered agreement whose clauses do not hash is refused, never thrown", () => {
        expect(anchorRegisteredAgreement({ clauses: { "0x12": {} } }, agreementHashOf(composed))).toBeNull();
    });

    it("hydrates the agreement that follows a repeated one", async () => {
        const second = { clauses: { [keyOf("figaro-handoff")]: {} } };
        const [first, other] = [agreementHashOf(composed), agreementHashOf(second)];
        const repeated: ProcessDesign = {
            agreements: [
                { id: "agreement-0", agreementHash: first, clauses: {}, follows: [] },
                { id: "agreement-1", agreementHash: first, clauses: {}, follows: ["agreement-0"] },
                { id: "agreement-2", agreementHash: other, clauses: {}, follows: ["agreement-1"] },
            ],
        };
        const hydrated = await hydrateProcessDesign(repeated, async (k) => (k === first ? composed : second));
        expect(Object.keys(hydrated!.agreements)).toEqual([first.toLowerCase(), other.toLowerCase()]);
    });

    it("a process design and an agreement are plain objects: nothing, or a function that carries the lists, is refused", () => {
        expect(anchorProcessDesign(undefined, OTHER)).toBeNull();
        const designFn = Object.assign(() => 0, { agreements: processDesign.agreements });
        expect(processDesignHashOf(designFn as never)).toBe(processDesignHashOf(processDesign));
        expect(anchorProcessDesign(designFn, processDesignHashOf(processDesign))).toBeNull();

        expect(anchorAgreement(undefined, OTHER)).toBeNull();
        const agreementFn = Object.assign(() => 0, { clauses: agreement.clauses });
        expect(computeCheckoutHash(agreementFn as never)).toBe(computeCheckoutHash(agreement));
        expect(anchorAgreement(agreementFn, computeCheckoutHash(agreement))).toBeNull();
    });
});
