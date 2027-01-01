import { readFileSync } from "node:fs";
import path from "node:path";
import { concat, keccak256, slice, type Hex } from "viem";
import { describe, it, expect } from "vitest";
import {
    computeClauseLeaf,
    computeCheckoutHash,
    buildLeafInclusionProof,
    buildSignedClauseInclusionProof,
    getClauseDataBytes,
    discloseClauseField,
    hashClauseData,
    verifyClauseFieldDisclosure,
    verifyClauseFieldInAgreement,
    verifyInclusionProof,
    withholdClauseContent,
    type Agreement,
    type AgreementClause,
} from "../src/agreement.js";
import { ozVerify, clauseLeaf, rootOf } from "./independentMerkle.js";
import { BUYER, SELLER } from "./parties.js";
import { labelHash, word } from "./hex.js";



const COMMERCE: AgreementClause = {
    clause: labelHash("figaro-commerce"),
    data: { lineItems: [{ itemId: "i-1", name: "Item", quantity: 1, unitPrice: "1000000000000000000" }] },
};
const GEO: AgreementClause = {
    clause: labelHash("figaro-geolocation"),
    data: {
        originGeohash: "dr5reg",
        destinationGeohash: "dr5reh",
    },
};
const GHG: AgreementClause = {
    clause: labelHash("figaro-emissions"),
    // The methodology is a free-form `standard` value on the clause; no scope
    // is stored (a reader derives it from topology). cross-checked clauses use
    // ABI encoding for clauseData — the clause values must be encoder-valid.
    data: { standard: "ISO 14064" },
};
const MODALITIES: AgreementClause = {
    clause: labelHash("figaro-modalities"),
    data: { modality: "pickup" },
};

function agreement(clauses: AgreementClause[]): Agreement {
    return {
        version: "a1",
        buyer: BUYER,
        seller: SELLER,
        clauses: [...clauses].sort((a, b) => a.clause.localeCompare(b.clause)),
    };
}

describe("computeClauseLeaf", () => {
    it("returns a bytes32 hex", () => {
        expect(computeClauseLeaf(COMMERCE)).toMatch(/^0x[0-9a-f]{64}$/);
    });

    it("is the leaf FigaroCore's consumers rebuild from the clause key and bytes (test/fixtures/merkle-vectors.json)", () => {
        // MerkleParityTest.t.sol and prover/lib/tests/merkle_parity.rs rebuild
        // each of these leaves from `clauseKey` and `clauseData` alone.
        const vectors = JSON.parse(readFileSync(path.resolve(__dirname, "../../test/fixtures/merkle-vectors.json"), "utf8")) as {
            agreements: { clauses: { clauseKey: Hex; clauseData: string; leaf: Hex }[] }[];
        };
        const clauses = vectors.agreements.flatMap((a) => a.clauses);
        expect(clauses.length).toBeGreaterThan(0);
        for (const c of clauses) {
            expect(computeClauseLeaf({ clause: c.clauseKey, data: JSON.parse(c.clauseData) as Record<string, unknown> })).toBe(c.leaf);
        }
    });

    it("changes when clause data changes", () => {
        const modified = { ...COMMERCE, data: { lineItems: [{ itemId: "i-1", name: "Item", quantity: 2, unitPrice: "1000000000000000000" }] } };
        expect(computeClauseLeaf(COMMERCE)).not.toBe(computeClauseLeaf(modified));
    });

    it("changes when clause key changes with identical data", () => {
        const leafA = computeClauseLeaf({ clause: labelHash("a"), data: { x: 1 } });
        const leafB = computeClauseLeaf({ clause: labelHash("b"), data: { x: 1 } });
        expect(leafA).not.toBe(leafB);
    });
});

describe("computeCheckoutHash", () => {
    it("empty agreement yields zero root", () => {
        expect(computeCheckoutHash(agreement([]))).toBe(word(0));
    });

    it("single-clause root equals the leaf", () => {
        const a = agreement([COMMERCE]);
        expect(computeCheckoutHash(a)).toBe(computeClauseLeaf(COMMERCE));
    });

    it("is the root an independent builder computes from the clause keys and data hashes", () => {
        for (const clauses of [[COMMERCE], [COMMERCE, GEO], [COMMERCE, GEO, GHG]]) {
            const leaves = clauses.map((c) => clauseLeaf(c.clause, hashClauseData(c)));
            expect(computeCheckoutHash(agreement(clauses))).toBe(rootOf(leaves));
        }
    });

    it("is deterministic and order-insensitive", () => {
        const h1 = computeCheckoutHash(agreement([COMMERCE, GEO, GHG]));
        const h2 = computeCheckoutHash(agreement([GHG, COMMERCE, GEO]));
        expect(h1).toBe(h2);
    });

    it("changes when any clause changes", () => {
        const h1 = computeCheckoutHash(agreement([COMMERCE, GHG]));
        const modified = { ...GHG, data: { ...GHG.data, standard: "PAS 2050" } };
        const h2 = computeCheckoutHash(agreement([COMMERCE, modified]));
        expect(h1).not.toBe(h2);
    });

    it("rejects agreements with duplicate clause keys", () => {
        const dup = { ...GHG, data: { ...GHG.data, standard: "PAS 2050" } };
        expect(() => computeCheckoutHash(agreement([GHG, dup])))
            .toThrow(/Duplicate clause keys/);
    });
});

describe("buildSignedClauseInclusionProof, checked by an independent verifier", () => {
    // Every proof the SDK builds is checked by `ozVerify`, a restatement of
    // OpenZeppelin's MerkleProof.verify written over @noble/hashes
    // (tests/independentMerkle.ts), never by the SDK's own verifier: a
    // builder and a verifier that agree with each other prove nothing.

    it("single clauseEntry: empty proof verifies", () => {
        const a = agreement([COMMERCE]);
        const root = computeCheckoutHash(a);
        const { leaf, proof } = buildSignedClauseInclusionProof(a, labelHash("figaro-commerce"));
        expect(proof).toHaveLength(0);
        expect(ozVerify(root, leaf, proof)).toBe(true);
    });

    it("two clauses: proof has one sibling per clause", () => {
        const a = agreement([COMMERCE, GHG]);
        const root = computeCheckoutHash(a);
        for (const s of a.clauses) {
            const { leaf, proof } = buildSignedClauseInclusionProof(a, s.clause);
            expect(proof).toHaveLength(1);
            expect(ozVerify(root, leaf, proof)).toBe(true);
        }
    });

    it("four clauses: every clause proves inclusion", () => {
        const a = agreement([COMMERCE, GEO, GHG, MODALITIES]);
        const root = computeCheckoutHash(a);
        for (const s of a.clauses) {
            const { leaf, proof } = buildSignedClauseInclusionProof(a, s.clause);
            expect(ozVerify(root, leaf, proof)).toBe(true);
        }
    });

    it("odd clause count: promoted leaf proves inclusion", () => {
        const a = agreement([COMMERCE, GEO, GHG]);
        const root = computeCheckoutHash(a);
        for (const s of a.clauses) {
            const { leaf, proof } = buildSignedClauseInclusionProof(a, s.clause);
            expect(ozVerify(root, leaf, proof)).toBe(true);
        }
    });

    it("rejects a proof against a different root", () => {
        const a1 = agreement([COMMERCE, GHG]);
        const a2 = agreement([COMMERCE, MODALITIES]);
        const { leaf, proof } = buildSignedClauseInclusionProof(a1, labelHash("figaro-commerce"));
        expect(ozVerify(computeCheckoutHash(a2), leaf, proof)).toBe(false);
    });

    it("throws when the clause is absent", () => {
        const a = agreement([COMMERCE]);
        expect(() => buildSignedClauseInclusionProof(a, labelHash("figaro-emissions")))
            .toThrow(/Clause not found/);
    });

    it("builds no proof for a leaf the tree does not hold", () => {
        const [held, absent] = [computeClauseLeaf(COMMERCE), computeClauseLeaf(GHG)];
        expect(buildLeafInclusionProof([held], held)).toEqual({ leaf: held, proof: [] });
        expect(() => buildLeafInclusionProof([held], absent)).toThrow(/leaf not in sorted tree/);
    });
});

describe("content-withheld clauseEntries (the private side of the data seam)", () => {
    it("a withheld clause yields the identical leaf — the plaintext is not needed to build it", () => {
        const withheld = withholdClauseContent(GEO);
        expect(withheld.data).toBeUndefined();
        expect(withheld.dataHash).toBe(hashClauseData(GEO));
        expect(computeClauseLeaf(withheld)).toBe(computeClauseLeaf(GEO));
    });

    it("an agreement root is unchanged when a clause is withheld", () => {
        const full = agreement([COMMERCE, GEO, GHG]);
        const partlyWithheld = agreement([COMMERCE, withholdClauseContent(GEO), GHG]);
        expect(computeCheckoutHash(partlyWithheld)).toBe(computeCheckoutHash(full));
    });

    it("a withheld clause still proves inclusion against the root", () => {
        const a = agreement([COMMERCE, withholdClauseContent(GEO), GHG]);
        const root = computeCheckoutHash(a);
        const { leaf, proof } = buildSignedClauseInclusionProof(a, labelHash("figaro-geolocation"));
        expect(ozVerify(root, leaf, proof)).toBe(true);
    });

    it("getClauseDataBytes refuses a withheld clauseEntry (only its fingerprint is known)", () => {
        const withheld = withholdClauseContent(GEO);
        expect(() => getClauseDataBytes(withheld)).toThrow(/content-withheld/);
    });
});

describe("an entry or a member that is not well formed is refused, never hashed", () => {
    const clause = labelHash("a private term");
    /** A set's data under a blinding field, which makes a field tree. */
    const data = { grade: "b", blinding: labelHash("a seed") };
    const dataHash = labelHash("a fingerprint");

    it.each<[string, Record<string, unknown>, RegExp]>([
        ["a dataHash of null beside the data", { data, dataHash: null }, /both plaintext data and a dataHash/],
        ["data of null beside a dataHash", { data: null, dataHash }, /both plaintext data and a dataHash/],
        ["a format alone beside a dataHash", { dataHash, dataHashFormat: 2 }, /fingerprint alone/],
        ["a blinding field alone beside a dataHash", { dataHash, blindingField: "blinding" }, /fingerprint alone/],
        ["a format of null beside a dataHash", { dataHash, dataHashFormat: null }, /fingerprint alone/],
        ["a blinding field of null beside a dataHash", { dataHash, blindingField: null }, /fingerprint alone/],
        ["a format of null and no blinding field", { data, dataHashFormat: null }, /no other format/],
        ["a blinding field of null and no format", { data, blindingField: null }, /no other format/],
        ["a blinding field and no format", { data, blindingField: "blinding" }, /no other format/],
        ["a format of 1", { data, dataHashFormat: 1, blindingField: "blinding" }, /no other format/],
        ["a format written as text", { data, dataHashFormat: "2", blindingField: "blinding" }, /no other format/],
        ["a blinding field that is a number", { data: { 5: data.blinding }, dataHashFormat: 2, blindingField: 5 }, /no other format/],
        ["a format and its blinding field with no data", { dataHashFormat: 2, blindingField: "blinding" }, /its field tree cannot be built/],
    ])("%s", (_what, members, reason) => {
        const entry = { clause, ...members } as unknown as AgreementClause;
        expect(() => hashClauseData(entry)).toThrow(reason);
        expect(() => computeCheckoutHash(agreement([entry]))).toThrow(reason);
    });

    it.each<[string, Record<string, unknown>, RegExp]>([
        ["whose content is withheld", { dataHash }, /is content-withheld — its fields cannot be disclosed/],
        ["with no format", { data }, /it is disclosed whole/],
        ["with a blinding field and no format", { data, blindingField: "blinding" }, /it is disclosed whole/],
        ["with a format of 1", { data, dataHashFormat: 1, blindingField: "blinding" }, /it is disclosed whole/],
        ["with a format of 3", { data, dataHashFormat: 3, blindingField: "blinding" }, /it is disclosed whole/],
        ["with a format written as text", { data, dataHashFormat: "2", blindingField: "blinding" }, /it is disclosed whole/],
        ["with a format and no blinding field", { data, dataHashFormat: 2 }, /it is disclosed whole/],
        ["with a blinding field that is a number", { data: { ...data, 5: data.blinding }, dataHashFormat: 2, blindingField: 5 }, /it is disclosed whole/],
    ])("no single field is disclosed of an entry %s", (_what, members, reason) => {
        const signed = agreement([{ clause, ...members } as unknown as AgreementClause]);
        expect(() => discloseClauseField(signed, clause, "grade")).toThrow(reason);
    });

    it("no field is disclosed of a clause the agreement does not hold", () => {
        expect(() => discloseClauseField(agreement([COMMERCE]), clause, "grade")).toThrow(/Clause not found/);
    });

    it.each(["provenance", "follows"])("an agreement whose %s is null has no root", (member) => {
        const signed = { ...agreement([COMMERCE]), [member]: null } as unknown as Agreement;
        expect(() => computeCheckoutHash(signed)).toThrow();
    });
});

describe("verifyInclusionProof takes 32-byte pieces alone, as the chain does", () => {
    it("refuses a proof whose pieces are cut at another length, though their bytes hash to the root", () => {
        const pair = [`0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`] as Hex[];
        const root = keccak256(concat(pair));
        expect(verifyInclusionProof(root, pair[0]!, [pair[1]!])).toBe(true);
        const bytes = concat(pair);
        const [short, long] = [slice(bytes, 0, 31), slice(bytes, 31)];
        expect(verifyInclusionProof(root, short, [long])).toBe(false);
        expect(verifyInclusionProof(root, long, [short])).toBe(false);
        expect(verifyInclusionProof("0x12", "0x12", [])).toBe(false);
    });
});

describe("a disclosed field checked against a spec that is null", () => {
    it("refuses the disclosure that opens with no spec asked for", () => {
        const seed = `0x${"5a".repeat(32)}` as Hex;
        const entry: AgreementClause = { clause: COMMERCE.clause, data: { note: "x", seed }, dataHashFormat: 2, blindingField: "seed" };
        const agreement: Agreement = { buyer: BUYER, seller: SELLER, clauses: [entry] } as Agreement;
        const disclosure = discloseClauseField(agreement, entry.clause, "note");
        expect(verifyClauseFieldDisclosure(disclosure, hashClauseData(entry))).toBe(true);
        expect(verifyClauseFieldDisclosure(disclosure, hashClauseData(entry), null as never)).toBe(false);
        expect(verifyClauseFieldInAgreement(disclosure, computeCheckoutHash(agreement))).toBe(true);
        expect(verifyClauseFieldInAgreement(disclosure, computeCheckoutHash(agreement), null as never)).toBe(false);
    });
});
