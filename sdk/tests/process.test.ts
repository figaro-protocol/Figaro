import { describe, it, expect } from "vitest";
import { keccak256, toHex, concat, type Hex } from "viem";
import {
    computeProcessLeaf,
    PROCESS_LEAF_DOMAIN,
    PROCESS_LEAF_DOMAIN_LABEL,
    PROCESS_DESIGN_CLAUSES_LEAF_KEY,
    agreementHashOf,
    assertNotReservedKey,
    buildAgreementInclusionProof,
    resolveAuthoredClauseKeys,
    agreementClauses,
    agreementLeafBytes,
    processDesignComposedClauseKeys,
    processDesignHashOf,
    processDesignLeaves,
    processDesignFollows,
    agreementClauseLeaves,
    buildRegisteredClauseInclusionProof,
} from "../src/process.js";
import type { ProcessDesign, RegisteredAgreement } from "../src/process.js";
import { PROVENANCE_LEAF_KEY, buildMerkleRoot, canonicalize, computeClauseLeaf, hashClauseData, sortLeaves } from "../src/agreement.js";
import { composeAuthoredProcessDesign, composeAuthoredAgreement, composeAuthoredAgreements } from "../src/projection.js";
import { hydrateAuthored } from "./hydrate.js";
import { keccakHex, ozVerify, processDesignLeaf, rootOf, utf8Hex } from "./independentMerkle.js";
import { authoredAgreements, jsonFilesIn, keyOf, rawSpecOf, readAuthored, specSourceFromFixtures, specSourceOf, specSourceOfEveryClause, viewOf } from "./specFixtures.js";
import { upperHex } from "./hex.js";

describe("processDesignComposedClauseKeys", () => {
    it("unions the process-design-scoped clauses with every agreement's clauses, sorted and de-duplicated", () => {
        const { processDesign, agreements } = hydrateAuthored({
            processDesignClauses: { [keyOf("figaro-applicable-law")]: {} },
            agreements: [
                { id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} } },
                { id: "agreement-1", clauses: { [keyOf("figaro-commerce")]: {}, [keyOf("figaro-handoff")]: {} } },
            ],
        });
        expect(processDesignComposedClauseKeys(processDesign, agreements)).toEqual(
            ["figaro-applicable-law", "figaro-commerce", "figaro-handoff"].map(keyOf).sort(),
        );
    });

    it("tolerates a process design without process-design-scoped clauseEntries, and refuses an agreement it cannot read", () => {
        const { processDesign, agreements } = hydrateAuthored({
            agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} } }],
        });
        expect(processDesignComposedClauseKeys(processDesign, agreements)).toEqual([keyOf("figaro-commerce")]);
        expect(() => processDesignComposedClauseKeys(processDesign, {})).toThrow(/not hydrated/);
    });
});

describe("the registered agreement hash", () => {
    const composed = { clauses: { [keyOf("figaro-commerce")]: {}, [keyOf("figaro-geolocation")]: {} } };

    it("is the merkle root over one leaf per composed clause, editorial prose excluded", () => {
        const leaves = Object.entries(composed.clauses).map(([clauseKey, fills]) =>
            computeClauseLeaf({ clause: clauseKey as Hex, data: fills }),
        );
        expect(agreementHashOf(composed)).toBe(buildMerkleRoot(sortLeaves(leaves)));
        expect(agreementClauseLeaves(composed)).toEqual(sortLeaves(leaves));
        expect(agreementHashOf({ ...composed, name: "A", summary: "B", description: "C" })).toBe(agreementHashOf(composed));
    });

    it("a one-clause agreement's hash is its clause's leaf", () => {
        const one = { clauses: { [keyOf("figaro-commerce")]: { x: 1 } } };
        expect(agreementHashOf(one)).toBe(computeClauseLeaf({ clause: keyOf("figaro-commerce"), data: { x: 1 } }));
    });

    it("every composed clause opens under the key, and under no other agreement's hash", () => {
        for (const clauseKey of Object.keys(composed.clauses) as Hex[]) {
            const { leaf, proof, fillsHash } = buildRegisteredClauseInclusionProof(composed, clauseKey);
            expect(fillsHash).toBe(keccak256(toHex(canonicalize(composed.clauses[clauseKey]))));
            expect(leaf).toBe(computeClauseLeaf({ clause: clauseKey, dataHash: fillsHash }));
            expect(ozVerify(agreementHashOf(composed), leaf, proof)).toBe(true);
            expect(ozVerify(agreementHashOf({ clauses: { [clauseKey]: {} } }), leaf, proof)).toBe(false);
        }
        expect(() => buildRegisteredClauseInclusionProof(composed, keyOf("figaro-handoff"))).toThrow(/not composed/);
    });

    it("refuses a duplicate clause key and a reserved format key", () => {
        const k = keyOf("figaro-commerce");
        expect(() => agreementHashOf({ clauses: { [k]: {}, [upperHex(k)]: {} } })).toThrow(/Duplicate/);
        expect(() => agreementHashOf({ clauses: { [PROCESS_DESIGN_CLAUSES_LEAF_KEY]: {} } })).toThrow(/reserved/);
    });

    it("moves with any clause or value", () => {
        expect(agreementHashOf({ clauses: { ...composed.clauses, [keyOf("figaro-handoff")]: {} } })).not.toBe(agreementHashOf(composed));
        expect(agreementHashOf({ clauses: { ...composed.clauses, [keyOf("figaro-commerce")]: { x: 1 } } })).not.toBe(agreementHashOf(composed));
    });
});

describe("the composition tree", () => {
    const A = `0x${"aa".repeat(32)}` as Hex;
    const B = `0x${"bb".repeat(32)}` as Hex;
    const COMMERCE = keyOf("figaro-commerce");

    it("is the root an independent builder computes from the published format, written out by hand", () => {
        // The process design's tree has no second implementation in the
        // contracts or the proof program, so its format is restated here in
        // literals and a few lines of @noble/hashes (tests/independentMerkle.ts):
        // a leaf is keccak256(keccak256(keccak256("figaro-process-design-leaf") ‖
        // key ‖ dataHash)); an agreement's data is the UTF-8 of the canonical
        // JSON {"agreement":i,"clauses":{…},"follows":[…]}; the process design clauses leaf's
        // key is keccak256("figaro-process-design-clauses") and its data the
        // canonical JSON of the process-design-scoped clauses.
        const LAW = keyOf("figaro-applicable-law");
        const design: ProcessDesign = {
            processDesignClauses: { [LAW]: { law: "x" } },
            agreements: [
                { id: "agreement-0", agreementHash: A, clauses: { [COMMERCE]: { x: 1 } } },
                { id: "agreement-1", agreementHash: B, clauses: {}, follows: ["agreement-0"] },
            ],
        };
        const leaf = (key: string, data: string) => processDesignLeaf(key, keccakHex(utf8Hex(data)));
        const leaves = [
            leaf(A, `{"agreement":0,"clauses":{"${COMMERCE}":{"x":1}},"follows":[]}`),
            leaf(B, `{"agreement":1,"clauses":{},"follows":["agreement-0"]}`),
            leaf(keccakHex(utf8Hex("figaro-process-design-clauses")), `{"${LAW}":{"law":"x"}}`),
        ];
        expect(processDesignHashOf(design)).toBe(rootOf(leaves));
        // Every membership proof the SDK builds opens under OpenZeppelin's rule.
        for (const i of [0, 1]) {
            const { leaf: l, proof } = buildAgreementInclusionProof(design, i);
            expect(l).toBe(leaves[i]);
            expect(ozVerify(processDesignHashOf(design), l, proof)).toBe(true);
        }
    });

    it("an agreement's bytes are canonical {agreement, clauses, follows}, agreement being the entry's index", () => {
        const bytes = agreementLeafBytes({ clauses: { [COMMERCE]: { x: 1 } }, follows: ["agreement-0"] }, 1);
        expect(Buffer.from(bytes.slice(2), "hex").toString("utf8"))
            .toBe(`{"agreement":1,"clauses":{"${COMMERCE}":{"x":1}},"follows":["agreement-0"]}`);
        // An absent follows commits as the root's empty list.
        expect(agreementLeafBytes({ clauses: {} }, 0)).toBe(agreementLeafBytes({ clauses: {}, follows: [] }, 0));
        // The edges are part of the process design's identity.
        const root: ProcessDesign = { agreements: [{ id: "agreement-0", agreementHash: A, clauses: {}, follows: [] }, { id: "agreement-1", agreementHash: B, clauses: {}, follows: ["agreement-0"] }] };
        const flat: ProcessDesign = { agreements: [{ id: "agreement-0", agreementHash: A, clauses: {}, follows: [] }, { id: "agreement-1", agreementHash: B, clauses: {}, follows: [] }] };
        expect(processDesignHashOf(root)).not.toBe(processDesignHashOf(flat));
        expect(() => agreementLeafBytes({ clauses: {} }, -1)).toThrow(/non-negative/);
        // One label named twice: the design could register but never check
        // out, since checkout's topology leaf refuses the repeated order hash.
        expect(() => agreementLeafBytes({ clauses: {}, follows: ["agreement-0", "agreement-0"] }, 1)).toThrow(/names entry agreement-0 twice/);
    });

    it("a one-entry process design's root is its agreement's leaf; terms add a leaf", () => {
        const one: ProcessDesign = { agreements: [{ id: "agreement-0", agreementHash: A, clauses: {} }] };
        const { leaf, proof, agreementContentHash } = buildAgreementInclusionProof(one, 0);
        expect(proof).toEqual([]);
        expect(processDesignHashOf(one)).toBe(leaf);
        expect(agreementContentHash).toBe(keccak256(agreementLeafBytes({ clauses: {} }, 0)));
        expect(leaf).toBe(computeProcessLeaf(A, agreementContentHash));
        const termed = { ...one, processDesignClauses: { [keyOf("figaro-applicable-law")]: { law: "x" } } };
        expect(processDesignLeaves(termed)).toHaveLength(2);
        expect(processDesignLeaves(termed)).toContain(
            computeProcessLeaf(PROCESS_DESIGN_CLAUSES_LEAF_KEY, hashClauseData({ clause: PROCESS_DESIGN_CLAUSES_LEAF_KEY, data: termed.processDesignClauses })),
        );
        expect(processDesignHashOf(termed)).not.toBe(processDesignHashOf(one));
        // Empty terms are no leaf.
        expect(processDesignHashOf({ ...one, processDesignClauses: {} })).toBe(processDesignHashOf(one));
    });

    it("the same agreement in two agreements is two leaves; editorial prose never moves the root", () => {
        const two: ProcessDesign = {
            agreements: [
                { id: "agreement-0", agreementHash: A, clauses: {}, follows: [] },
                { id: "agreement-1", agreementHash: A, clauses: {}, follows: ["agreement-0"] },
            ],
        };
        expect(new Set(processDesignLeaves(two)).size).toBe(2);
        expect(processDesignHashOf({ ...two, name: "x", faq: [{ question: "q", answer: "a" }] })).toBe(processDesignHashOf(two));
        for (const i of [0, 1]) {
            const { leaf, proof } = buildAgreementInclusionProof(two, i);
            expect(ozVerify(processDesignHashOf(two), leaf, proof)).toBe(true);
        }
        expect(() => buildAgreementInclusionProof(two, 2)).toThrow(/not in the process design/);
    });

    it("a process design leaf carries the process design tree's domain, so a process design hash never shares the agreement format's shape", () => {
        expect(PROCESS_LEAF_DOMAIN).toBe(keccak256(toHex(PROCESS_LEAF_DOMAIN_LABEL)));
        const dataHash = keccak256(agreementLeafBytes({ clauses: {} }, 0));
        const processDesignLeaf = computeProcessLeaf(A, dataHash);
        const agreementFormatLeaf = computeClauseLeaf({ clause: A, dataHash });
        expect(processDesignLeaf).not.toBe(agreementFormatLeaf);
        expect(processDesignLeaf).toBe(keccak256(keccak256(concat([PROCESS_LEAF_DOMAIN, A, dataHash]))));
        // a one-agreement process design's root is its process design leaf, never the clause-shaped leaf of the same key and bytes
        const one = { agreements: [{ id: "agreement-0", agreementHash: A, clauses: {} }] };
        expect(processDesignHashOf(one)).toBe(processDesignLeaf);
        expect(processDesignHashOf(one)).not.toBe(agreementHashOf({ clauses: { [A]: {} } }));
    });

    it("a membership proof under a different root does not verify", () => {
        const t1: ProcessDesign = { agreements: [{ id: "agreement-0", agreementHash: A, clauses: {} }, { id: "agreement-1", agreementHash: B, clauses: {} }] };
        const t2: ProcessDesign = { agreements: [{ id: "agreement-0", agreementHash: B, clauses: {} }, { id: "agreement-1", agreementHash: A, clauses: {} }] };
        const { leaf, proof } = buildAgreementInclusionProof(t1, 0);
        expect(ozVerify(processDesignHashOf(t2), leaf, proof)).toBe(false);
    });

    it("refuses the two reserved format keys as an agreement's agreement hash", () => {
        for (const reserved of [PROVENANCE_LEAF_KEY, PROCESS_DESIGN_CLAUSES_LEAF_KEY]) {
            const t: ProcessDesign = { agreements: [{ id: "agreement-0", agreementHash: reserved, clauses: {} }] };
            expect(() => processDesignHashOf(t)).toThrow(/reserved format key/);
            expect(() => assertNotReservedKey(reserved)).toThrow(/reserved format key/);
        }
        expect(PROCESS_DESIGN_CLAUSES_LEAF_KEY).toBe(keccak256(toHex("figaro-process-design-clauses")));
    });
});

describe("an agreement's clauses at checkout", () => {
    const COMMERCE = keyOf("figaro-commerce");
    const hydrated = hydrateAuthored({
        agreements: [
            { id: "agreement-0", clauses: { [COMMERCE]: {} }, follows: [] },
            { id: "agreement-1", clauses: { [COMMERCE]: {} }, follows: ["agreement-0"] },
        ],
    });

    it("one registered agreement serves both agreements; each agreement's fill merges over it", () => {
        const [s0, s1] = hydrated.processDesign.agreements;
        expect(s0.agreementHash).toBe(s1.agreementHash);
        expect(agreementClauses(hydrated, s1)).toEqual({ [COMMERCE]: {} });
        expect(agreementClauses(hydrated, { ...s1, clauses: { [COMMERCE]: { x: 1 } } })).toEqual({ [COMMERCE]: { x: 1 } });
        expect(processDesignFollows(s1)).toEqual(["agreement-0"]);
        expect(processDesignFollows(s0)).toEqual([]);
    });

    it("refuses an agreement fill naming a clause its agreement does not compose", () => {
        const entry = { ...hydrated.processDesign.agreements[0], clauses: { [keyOf("figaro-handoff")]: { x: 1 } } };
        expect(() => agreementClauses(hydrated, entry)).toThrow(/does not compose/);
    });
});

describe("composeAuthoredAgreement + composeAuthoredProcessDesign (seed-time derivation)", () => {
    const names = ["figaro-commerce", "figaro-applicable-law", "figaro-handoff"];
    const specs = specSourceFromFixtures(names);
    /** The commerce clause, named as a designer composes it. */
    const COMMERCE = { "figaro-commerce": {} };
    /** The commerce clause alone: a complete agreement with nothing else composed. */
    const base = composeAuthoredAgreement({ name: "Line items", clauses: { ...COMMERCE } }, specs).document;

    it("composes an authored agreement by name: the words ride beside the clauses, outside the key", () => {
        const { document, agreementHash } = composeAuthoredAgreement(
            { name: "A hand-off", summary: "one hand-off", clauses: { ...COMMERCE, "figaro-handoff": {} } },
            specs,
        );
        expect(document.clauses).toEqual({ [keyOf("figaro-commerce")]: {}, [keyOf("figaro-handoff")]: {} });
        expect(document.name).toBe("A hand-off");
        expect(agreementHash).toBe(agreementHashOf({ clauses: document.clauses }));
        expect(agreementHashOf(document)).toBe(agreementHash);
        expect(() => composeAuthoredAgreement({ name: "none" }, specs)).toThrow(/no clauses/);
        // No clause of any shape is required — commerce is the designer's
        // choice, since the commitment carries the payment — but an empty
        // composition hashes to bytes32(0), which the registry refuses.
        expect(composeAuthoredAgreement({ clauses: { "figaro-handoff": {} } }, specs).document.clauses)
            .toEqual({ [keyOf("figaro-handoff")]: {} });
        expect(() => composeAuthoredAgreement({ clauses: {} }, specs)).toThrow(/composes no clause/);
    });

    const WORDS = { name: "A hand-off", summary: "one hand-off", description: "Goods change hands once." };
    const PICTURED = { ...WORDS, imageURI: "ipfs://bafyimage", imageAlt: "A harbor at dawn", faq: [{ question: "Who carries?", answer: "The seller." }] };

    it("carries every word the designer wrote into the document, and no key for one left out", () => {
        const agreementOf = (words: object) => composeAuthoredAgreement({ ...words, clauses: COMMERCE }, specs).document;
        const designWith = (words: object) =>
            composeAuthoredProcessDesign({ ...words, agreements: [{ id: "agreement-0", agreement: "bare" }] }, { bare: base }, specs).processDesign;
        const { agreements } = designWith({});
        for (const words of [WORDS, {}]) expect(agreementOf(words)).toStrictEqual({ ...words, clauses: base.clauses });
        for (const words of [PICTURED, {}]) expect(designWith(words)).toStrictEqual({ ...words, agreements });
        // A null is not given: each field written as null is left out, and the others stay.
        for (const field of Object.keys(WORDS)) {
            const { [field]: _left, ...others } = WORDS as Record<string, unknown>;
            expect(agreementOf({ ...WORDS, [field]: null }), field).toStrictEqual({ ...others, clauses: base.clauses });
        }
        for (const field of [...Object.keys(PICTURED), "processDesignClauses"]) {
            const { [field]: _left, ...others } = PICTURED as Record<string, unknown>;
            expect(designWith({ ...PICTURED, [field]: null }), field).toStrictEqual({ ...others, agreements });
        }
    });

    it("composes a set of authored agreements by name", () => {
        const composed = composeAuthoredAgreements({
            handoff: { clauses: { ...COMMERCE, "figaro-handoff": {} } },
            base: { name: "Line items", clauses: { ...COMMERCE } },
        }, specs);
        expect(composed.base.agreementHash).toBe(agreementHashOf(base));
        expect(composed.handoff.document.clauses).toEqual({ ...base.clauses, [keyOf("figaro-handoff")]: {} });
    });

    it("assembles an authored process design over named agreements: the entry binds the agreement's hash and carries its own parents", () => {
        const handoff = composeAuthoredAgreement({ clauses: { ...COMMERCE, "figaro-handoff": {} } }, specs).document;
        const bare = base;
        const { processDesign, agreements } = composeAuthoredProcessDesign({
            name: "editorial",
            processDesignClauses: { "figaro-applicable-law": {} },
            agreements: [
                { id: "agreement-0", agreement: "bare" },
                { id: "agreement-1", agreement: "bare", follows: ["agreement-0"] },
                { id: "agreement-2", agreement: "handoff", follows: ["agreement-0"] },
            ],
        }, { bare, handoff }, specs);
        expect(processDesign.name).toBe("editorial");
        expect(processDesign.imageURI).toBeUndefined();
        expect(processDesign.processDesignClauses).toEqual({ [keyOf("figaro-applicable-law")]: {} });
        // Two agreements bind one agreement; the set holds each distinct one once.
        expect(Object.keys(agreements)).toHaveLength(2);
        expect(processDesign.agreements[0].agreementHash).toBe(processDesign.agreements[1].agreementHash);
        expect(processDesign.agreements[0].agreementHash).toBe(agreementHashOf(bare));
        expect(processDesign.agreements[2].agreementHash).toBe(agreementHashOf(handoff));
        expect(processDesign.agreements[0]).toMatchObject({ clauses: {}, follows: [] });
        expect(processDesign.agreements[1]).toMatchObject({ clauses: {}, follows: ["agreement-0"] });
        expect(composeAuthoredProcessDesign({ agreements: [{ id: "", agreement: "bare" }] }, { bare }, specs).processDesign.agreements[0].id).toBe("");
        for (const entry of processDesign.agreements) expect(agreementHashOf(agreements[entry.agreementHash])).toBe(entry.agreementHash);
    });

    it("carries the designer's image and its words into the built document, outside the hash", () => {
        const written = { agreements: [{ id: "agreement-0", agreement: "bare" }] };
        const plain = composeAuthoredProcessDesign(written, { bare: base }, specs).processDesign;
        const pictured = composeAuthoredProcessDesign(
            { ...written, imageURI: "ipfs://bafyimage", imageAlt: "A harbor at dawn" }, { bare: base }, specs).processDesign;
        expect(pictured.imageURI).toBe("ipfs://bafyimage");
        expect(pictured.imageAlt).toBe("A harbor at dawn");
        expect(processDesignHashOf(pictured)).toBe(processDesignHashOf(plain));
    });

    it("holds a written design's process-wide clauses to the drawn design's rule", () => {
        const agreements = [{ id: "agreement-0", agreement: "bare" }];
        const compose = (processDesignClauses: Record<string, unknown>) =>
            composeAuthoredProcessDesign({ processDesignClauses, agreements }, { bare: base }, specs).processDesign.processDesignClauses;
        expect(() => compose({ "figaro-commerce": {} })).toThrow(/does not declare design\.scope "process-design"/);
        // A value the spec does not give the designer to fill is the order's, and is not kept.
        expect(compose({ "figaro-applicable-law": { applicableLaw: "ch" } })).toEqual({ [keyOf("figaro-applicable-law")]: {} });
    });

    it("refuses a named agreement that composes a clause the design composes for the whole process design", () => {
        // An agreement handed over as registered, written by hand: it never
        // went through `composeAuthoredAgreement`, which refuses the scope.
        const LAW = keyOf("figaro-applicable-law");
        const compose = (clauseKey: string) => {
            const stray = { clauses: { ...base.clauses, [clauseKey]: {} } };
            return {
                stray,
                run: () => composeAuthoredProcessDesign({
                    processDesignClauses: { "figaro-applicable-law": {} },
                    agreements: [{ id: "agreement-0", agreement: "bare" }, { id: "agreement-1", agreement: "stray", follows: ["agreement-0"] }],
                }, { bare: base, stray }, specs),
            };
        };
        for (const clauseKey of [LAW, upperHex(LAW)]) {
            const { stray, run } = compose(clauseKey);
            expect(run).toThrow(new RegExp(`clause ${LAW}.*agreement-1.*${agreementHashOf(stray)}`, "i"));
        }
    });

    it("refuses a entry that names no agreement, an unknown one, or inline clauses", () => {
        const bare = base;
        for (const agreement of [undefined, null, "", 5]) {
            expect(() => composeAuthoredProcessDesign({ agreements: [{ id: "o", agreement }] }, { bare }, specs)).toThrow(/names no agreement/);
        }
        expect(() => composeAuthoredProcessDesign({ agreements: [{ id: "o", agreement: "nope" }] }, { bare }, specs)).toThrow(/not among the authored agreements/);
        for (const clauses of [{}, null]) {
            expect(() => composeAuthoredProcessDesign({ agreements: [{ id: "o", agreement: "bare", clauses }] }, { bare }, specs)).toThrow(/inline/);
        }
        expect(() => composeAuthoredProcessDesign({ agreements: [] }, { bare }, specs)).toThrow(/no agreements/);
    });

    it("derives every reference process design in process-designs/ over agreements/ against clauses/, each agreement file bound", () => {
        const all = specSourceOfEveryClause();
        const authoredByName = authoredAgreements();
        const byName: Record<string, RegisteredAgreement> = {};
        for (const [name, { document, agreementHash }] of Object.entries(composeAuthoredAgreements(authoredByName, all))) {
            expect(document.name, `${name}.json carries its name`).toBeTruthy();
            expect(agreementHashOf(document)).toBe(agreementHash);
            byName[name] = document;
        }
        const used = new Set<string>();
        for (const file of jsonFilesIn("process-designs")) {
            const authored = readAuthored("process-designs", file) as { agreements: { agreement: string }[] };
            for (const entry of authored.agreements) used.add(entry.agreement);
            const { processDesign, agreements } = composeAuthoredProcessDesign(authored, byName, all);
            for (const key of processDesignComposedClauseKeys(processDesign, agreements)) expect(all.get(key), `${file} ${key}`).toBeDefined();
            expect(processDesignHashOf(processDesign)).toMatch(/^0x[0-9a-f]{64}$/);
            for (const entry of processDesign.agreements) expect(agreements[entry.agreementHash], `${file} ${entry.id}`).toBeDefined();
        }
        for (const name of Object.keys(byName)) expect(used.has(name), `agreements/${name}.json is bound by a reference process design`).toBe(true);
    });
});

describe("resolveAuthoredClauseKeys (seed-time authoring resolver)", () => {
    const specs = specSourceFromFixtures(["figaro-commerce", "figaro-applicable-law", "figaro-data-license"]);

    it("rewrites a name-keyed process design's agreements and process-design-scoped clauses to keys", () => {
        const authored = {
            name: "editorial",
            processDesignClauses: { "figaro-applicable-law": { law: "x" } },
            agreements: [{ id: "agreement-0", clauses: { "figaro-commerce": {}, "figaro-data-license": {} } }],
        };
        const resolved = resolveAuthoredClauseKeys(authored, specs) as unknown as {
            name: string; processDesignClauses: unknown; agreements: { clauses: Record<string, unknown> }[];
        };
        expect(resolved.name).toBe("editorial");
        expect(resolved.processDesignClauses).toEqual({ [keyOf("figaro-applicable-law")]: { law: "x" } });
        expect(resolved.agreements[0].clauses).toEqual({
            [keyOf("figaro-commerce")]: {},
            [keyOf("figaro-data-license")]: {},
        });
        // The input is not mutated.
        expect(Object.keys(authored.agreements[0].clauses)).toEqual(["figaro-commerce", "figaro-data-license"]);
    });

    it("rewrites a member document's named clause references to clauseKey", () => {
        const profile = {
            name: "m",
            processDesignBindings: [{ bindingId: "b", coSellerBindings: [{ clauseId: "figaro-commerce", addresses: [] }] }],
            profileClauseValues: { "figaro-commerce": { a: 1 } },
        };
        const resolved = resolveAuthoredClauseKeys(profile, specs) as unknown as Record<string, any>;
        expect(resolved.processDesignBindings[0].coSellerBindings[0]).toEqual({ clauseKey: keyOf("figaro-commerce"), addresses: [] });
        expect(resolved.profileClauseValues).toEqual({ [keyOf("figaro-commerce")]: { a: 1 } });

        const catalog = { items: [{ id: "i", clauseValues: { "figaro-commerce": {} } }] };
        const c = resolveAuthoredClauseKeys(catalog, specs) as unknown as Record<string, any>;
        expect(c.items[0].clauseValues).toEqual({ [keyOf("figaro-commerce")]: {} });
    });

    it("refuses a name two loaded specs share unless written name@version, and resolves the stated one", () => {
        const v1 = rawSpecOf("figaro-commerce");
        const v2 = { ...v1, version: (v1.version as number) + 1 };
        const twoCommerce = specSourceOf([viewOf(v1), viewOf(v2)]);
        const doc = { agreements: [{ id: "agreement-0", clauses: { "figaro-commerce": {} } }] };
        expect(() => resolveAuthoredClauseKeys(doc, twoCommerce)).toThrow(/names 2 loaded clause specs/);
        const pinned = { agreements: [{ id: "agreement-0", clauses: { [`figaro-commerce@${v2.version}`]: {} } }] };
        const resolved = resolveAuthoredClauseKeys(pinned, twoCommerce) as unknown as { agreements: { clauses: Record<string, unknown> }[] };
        expect(Object.keys(resolved.agreements[0].clauses)).toEqual([viewOf(v2).clauseKey]);
    });

    it("refuses a name no loaded spec carries, and a version map", () => {
        expect(() => resolveAuthoredClauseKeys({ agreements: [{ id: "o", clauses: { "figaro-nope": {} } }] }, specs))
            .toThrow(/no loaded clause spec is named "figaro-nope"/);
        expect(() => resolveAuthoredClauseKeys({ agreements: [{ id: "o", clauses: {}, clauseVersions: {} }] }, specs))
            .toThrow(/version map/);
    });

    it("resolves every authored agreement in agreements/ and every reference process design's process-design-scoped clauses against clauses/", () => {
        const all = specSourceOfEveryClause();
        for (const file of jsonFilesIn("agreements")) {
            const resolved = resolveAuthoredClauseKeys(readAuthored("agreements", file), all) as {
                clauses: Record<string, unknown>;
            };
            for (const key of Object.keys(resolved.clauses)) expect(all.get(key as Hex), `${file} ${key}`).toBeDefined();
        }
        for (const file of jsonFilesIn("process-designs")) {
            const resolved = resolveAuthoredClauseKeys(readAuthored("process-designs", file), all) as {
                processDesignClauses?: Record<string, unknown>;
            };
            for (const key of Object.keys(resolved.processDesignClauses ?? {})) expect(all.get(key as Hex), `${file} ${key}`).toBeDefined();
        }
    });
});
