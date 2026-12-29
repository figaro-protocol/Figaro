/**
 * One field of a private clause, disclosed alone.
 *
 * A clause whose committed set is private is hashed as a FIELD TREE: one leaf
 * per present field of its data, each under a blinding value of its own
 * derived from the set's blinding value (drawn fresh for each commitment) and
 * the field's name; the leaves are laid out in the order of their name hashes
 * and paired left to right, and the data hash commits to the list of present
 * names beside the tree's root. A party hands over one field's value, its
 * blinding value, the list of present names and the sibling hashes; the
 * reader recomputes the data hash and the agreement root, and learns that
 * this is THE value of that field in that entry. A clause with only public
 * fields, and every private entry signed before the field tree, keep the
 * fingerprint they had: the vectors in the first two groups were computed at
 * the tree before this format, by the format-1 hasher. The field tree's own
 * vectors are `test/fixtures/field-tree-vectors.json`, made once by a second
 * implementation (`fieldTreeReference.ts`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { concat, keccak256, toHex, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import {
    anchorAgreement,
    buildOrderAgreement,
    buildSignedClauseInclusionProof,
    canonicalize,
    clauseFieldBlinding,
    clauseFieldLeaf,
    clauseFieldTree,
    computeCheckoutHash,
    discloseClauseField,
    FIELD_BLINDING_DOMAIN,
    FIELD_LEAF_DOMAIN,
    FIELD_TREE_DOMAIN,
    hashClauseData,
    publicForm,
    validateCommitmentAgreement,
    verifyClauseFieldDisclosure,
    verifyClauseFieldInAgreement,
    verifyInclusionProof,
    withClauseBlinding,
    withholdClauseContent,
    type Agreement,
    type AgreementClause,
    type ClauseFieldDisclosure,
} from "../src/index.js";
import { buildBuyerOffer } from "../src/agent/originate.js";
import { itemLine } from "./offerHandshake.js";
import type { Commitment } from "../src/types.js";
import { refFieldTree, refPath, refTreeInOrder, refHex } from "./fieldTreeReference.js";
import { hydrateAuthored } from "./hydrate.js";
import { keyOf, specSourceFromFixtures, specSourceWithRegistrations, viewOf, BLINDING_FIELD } from "./specFixtures.js";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { CHAIN_ID } from "./parties.js";

/** A clause no one has seen, with a private committed set: a value of three
 *  possibilities, a free string, an optional note, and the blinding field. */
function PRIVATE_RAW() {
    return {
        clauseId: "test-private-term",
        version: 1,
        title: "Private term",
        description: "A private committed set.",
        fields: [
            { name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" },
            { name: "lot", type: "string", required: true, disposition: "private" },
            BLINDING_FIELD,
        ] as Record<string, unknown>[],
    };
}
const PRIVATE = viewOf(PRIVATE_RAW());
/** A private boolean beside an enumeration, for the guess test. */
const FLAG = viewOf({
    clauseId: "test-private-flag",
    version: 1,
    title: "Private flag",
    description: "A private boolean.",
    fields: [
        { name: "hazardous", type: "boolean", required: true, disposition: "private" },
        { name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" },
        BLINDING_FIELD,
    ],
});
const SPECS = specSourceWithRegistrations(specSourceFromFixtures(["figaro-commerce", "figaro-geolocation"]), [PRIVATE, FLAG]);
const COMMERCE_KEY = keyOf("figaro-commerce");
const GEO_KEY = keyOf("figaro-geolocation");
const B = "0x00000000000000000000000000000000000000b1" as const;
const S = "0x00000000000000000000000000000000000000c2" as const;
const COMMERCE = itemLine("1000");
const GEO = { geohash: "u0yjjd" };
const SEED = `0x${"ab".repeat(32)}` as Hex;
const HELD = { grade: "b", lot: "L-7", blinding: SEED };

const entryOf = (agreement: Agreement, key: Hex): AgreementClause => agreement.clauses.find((c) => c.clause === key)!;
const built = buildOrderAgreement(B, S, { [COMMERCE_KEY]: COMMERCE, [PRIVATE.clauseKey]: HELD }, SPECS);
const dataHashOf = (agreement: Agreement, key: Hex): Hex => hashClauseData(entryOf(agreement, key));

describe("4. a clause with only public fields keeps the fingerprint it had (vectors from the tree before the field tree)", () => {
    it("the data hashes and the checkoutHash of a public agreement are unchanged", () => {
        const pub = buildOrderAgreement(B, S, { [COMMERCE_KEY]: COMMERCE, [GEO_KEY]: GEO }, SPECS);
        expect(pub.agreement.clauses.map((c) => [c.clause, hashClauseData(c)])).toEqual([
            ["0x128c1085a5bb6ac319b038833c1b41ae9ca8652e78a50cd2f4052abe586cba02", "0x00a033ff1bdd8f0f4f625a70e52c70e09718f3fd43de816634aa84e0197a313f"],
            ["0x3e11b40c634201ccad7259015c9536d264ddaff62dc112b35e299b97cf531926", "0xfef3673e4872a3aa4d0a1d6fa0fc7d4dcc04ca5f9c98814c7feb4398761befbf"],
        ]);
        expect(pub.checkoutHash).toBe("0xce1f3c8f3d14dca54e4e719e4983e2b07be882f21243f6164dfe5f7c6e5ea6fc");
        // A public entry carries no format: its fingerprint is keccak256 of
        // the canonical bytes anyone reproduces from the published content.
        for (const c of pub.agreement.clauses) {
            expect(Object.keys(c).sort()).toEqual(["clause", "data"]);
            expect(hashClauseData(c)).toBe(keccak256(toHex(canonicalize(c.data))));
        }
    });

    it("the clause key of the private spec is unchanged: the field tree adds nothing to a spec", () => {
        expect(PRIVATE.clauseKey).toBe("0xcd35c47d64eb33054ef97b6a166b36a2e6085ed4de095ffbf8d3c4c1601175b6");
    });
});

describe("6. a private entry signed before the field tree is read as it was signed", () => {
    /** The agreement buildOrderAgreement made for HELD before the field tree,
     *  as a party holds it: no format on the private entry. */
    const SIGNED_BEFORE: Agreement = {
        version: "a1",
        buyer: B,
        seller: S,
        clauses: [
            { clause: COMMERCE_KEY, data: COMMERCE },
            { clause: PRIVATE.clauseKey, data: HELD },
        ],
    };
    const SIGNED_ROOT = "0xadffc4f0bd9fb1991a64d491b5eced311bd4e8914068d010749ba0d73a6b9cf9" as Hex;

    it("keeps its data hash (the one blinding value, the whole set) and its checkoutHash", () => {
        expect(dataHashOf(SIGNED_BEFORE, PRIVATE.clauseKey)).toBe("0xe22efbcd591e8159d46ae70cd4cb180d222869baf43ef0a87152ed03f6affbc4");
        expect(computeCheckoutHash(SIGNED_BEFORE)).toBe(SIGNED_ROOT);
        expect(anchorAgreement(JSON.parse(JSON.stringify(SIGNED_BEFORE)), SIGNED_ROOT)).not.toBeNull();
        expect(computeCheckoutHash(publicForm(SIGNED_BEFORE, SPECS))).toBe(SIGNED_ROOT);
    });

    it("a reader tells the two apart by the entry: the old one carries no format and is disclosed whole", () => {
        expect(entryOf(SIGNED_BEFORE, PRIVATE.clauseKey).dataHashFormat).toBeUndefined();
        expect(entryOf(built.agreement, PRIVATE.clauseKey)).toEqual(expect.objectContaining({ dataHashFormat: 2, blindingField: "blinding" }));
        expect(() => discloseClauseField(SIGNED_BEFORE, PRIVATE.clauseKey, "grade")).toThrow(/disclosed whole/);
        // The same values built now make another fingerprint, so the old
        // signature is never reread under the field tree.
        expect(built.checkoutHash).not.toBe(SIGNED_ROOT);
    });
});

/** The field tree's frozen vectors (`fieldTreeReference.ts` made them). */
const fixture = JSON.parse(readFileSync(path.resolve(__dirname, "../../test/fixtures/field-tree-vectors.json"), "utf8")) as {
    vectors: ({
        label: string; blindingField: string; data: Record<string, unknown>; names: string[]; blindings: Hex[];
        leaves: Hex[]; fieldRoot: Hex; namesHash: Hex; dataHash: Hex; paths: Hex[][];
    } & Record<string, unknown>)[];
};

/** The order a field tree lays its names out in: by name hash. */
const byNameHash = (x: string, y: string) => keccak256(toHex(x)).localeCompare(keccak256(toHex(y)));

describe("M1. the field tree's frozen vectors, from a second implementation", () => {
    it("covers one field, two, an odd count, an absent optional field, a boolean, a nested value, non-ASCII names and five leaves", () => {
        expect(fixture.vectors.map((v) => v.leaves.length)).toEqual([2, 3, 3, 4, 2, 4, 4, 5]);
    });

    it.each(fixture.vectors.map((v) => [v.label, v] as const))("%s: the SDK's tree, data hash and every disclosure match the frozen hex", (_label, v) => {
        const tree = clauseFieldTree(v.data, v.blindingField);
        expect(tree.names).toEqual(v.names);
        expect(tree.leaves).toEqual(v.leaves);
        expect(tree.fieldRoot).toBe(v.fieldRoot);
        expect(tree.namesHash).toBe(v.namesHash);
        expect(tree.dataHash).toBe(v.dataHash);
        expect(hashClauseData({ clause: PRIVATE.clauseKey, data: v.data, dataHashFormat: 2, blindingField: v.blindingField })).toBe(v.dataHash);
        v.names.forEach((name, i) => {
            expect(clauseFieldBlinding(v.data[v.blindingField], name)).toBe(v.blindings[i]);
            if (name === v.blindingField) return;
            const agreement: Agreement = { version: "a1", buyer: B, seller: S, clauses: [{ clause: PRIVATE.clauseKey, data: v.data, dataHashFormat: 2, blindingField: v.blindingField }] };
            const d = discloseClauseField(agreement, PRIVATE.clauseKey, name);
            expect(d.names).toEqual(v.names);
            expect(d.fieldProof).toEqual(v.paths[i]);
            expect(verifyClauseFieldDisclosure(d, v.dataHash)).toBe(true);
        });
    });
});

describe("1. one private field is disclosed with its value, its blinding value, the present names and its path", () => {
    it("the data hash commits to the present names and to the ordered tree, by the stated formula", () => {
        const entry = entryOf(built.agreement, PRIVATE.clauseKey);
        const tree = clauseFieldTree(HELD, "blinding");
        // The order is that of the name hashes.
        const byHash = Object.keys(HELD).sort(byNameHash);
        expect(tree.names).toEqual(byHash);
        const leaves = byHash.map((f) => clauseFieldLeaf(f, HELD[f as keyof typeof HELD], clauseFieldBlinding(SEED, f)));
        expect(tree.leaves).toEqual(leaves);
        // Three leaves: the first two pair left then right, the third is carried up.
        const root = keccak256(concat([keccak256(concat([leaves[0]!, leaves[1]!])), leaves[2]!]));
        expect(tree.fieldRoot).toBe(root);
        const namesHash = keccak256(concat(byHash.map((f) => keccak256(toHex(f)))));
        expect(hashClauseData(entry)).toBe(keccak256(concat([FIELD_TREE_DOMAIN, namesHash, root])));
        // A field leaf: 128 bytes under its own domain, hashed twice.
        const b = clauseFieldBlinding(SEED, "grade");
        expect(b).toBe(keccak256(concat([FIELD_BLINDING_DOMAIN, SEED, keccak256(toHex("grade"))])));
        expect(clauseFieldLeaf("grade", "b", b)).toBe(keccak256(keccak256(concat([FIELD_LEAF_DOMAIN, keccak256(toHex("grade")), keccak256(toHex('"b"')), b]))));
    });

    it("a reader with the disclosure alone recomputes the data hash, the clause leaf the chain rebuilds, and the signed root", () => {
        const d = discloseClauseField(built.agreement, PRIVATE.clauseKey, "grade");
        // What is handed over: no other field's value, nor the seed.
        expect(Object.keys(d).sort()).toEqual(["blinding", "clause", "clauseProof", "field", "fieldProof", "names", "value"]);
        const text = JSON.stringify(d);
        for (const hidden of ["L-7", SEED.slice(2), "abababab"]) expect(text).not.toContain(hidden);
        const dataHash = dataHashOf(built.agreement, PRIVATE.clauseKey);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(true);
        expect(verifyClauseFieldInAgreement(d, built.checkoutHash)).toBe(true);
        expect(verifyClauseFieldInAgreement(d, built.checkoutHash, PRIVATE)).toBe(true);
        // The chain's own leaf rule over the data hash, under the signed root.
        const leaf = keccak256(keccak256(concat([PRIVATE.clauseKey, dataHash])));
        expect(verifyInclusionProof(built.checkoutHash, leaf, d.clauseProof)).toBe(true);
        expect(d.clauseProof).toEqual(buildSignedClauseInclusionProof(built.agreement, PRIVATE.clauseKey).proof);
    });

    it("the public form withholds the clause as its data hash, and a disclosed field opens to it", () => {
        const pinned = publicForm(built.agreement, SPECS);
        expect(computeCheckoutHash(pinned)).toBe(built.checkoutHash);
        const withheld = entryOf(pinned, PRIVATE.clauseKey);
        expect(withheld).toEqual(withholdClauseContent(entryOf(built.agreement, PRIVATE.clauseKey)));
        expect(Object.keys(withheld).sort()).toEqual(["clause", "dataHash"]);
        expect(verifyClauseFieldDisclosure(discloseClauseField(built.agreement, PRIVATE.clauseKey, "lot"), withheld.dataHash!)).toBe(true);
    });

    it("the blinding field is never disclosed, since its value opens every sibling", () => {
        expect(() => discloseClauseField(built.agreement, PRIVATE.clauseKey, "blinding")).toThrow(/blinding field/);
        expect(() => discloseClauseField(built.agreement, PRIVATE.clauseKey, "absent")).toThrow(/no field absent/);
        expect(() => discloseClauseField(built.agreement, COMMERCE_KEY, "lineItems")).toThrow(/disclosed whole/);
    });

    it("the present names show which optional fields are absent: the format reveals it, and says so", () => {
        const withNote = viewOf({ ...PRIVATE_RAW(), clauseId: "test-private-note", fields: [...PRIVATE_RAW().fields, { name: "note", type: "string", required: false, disposition: "private" }] });
        const specs = specSourceWithRegistrations(SPECS, [withNote]);
        const without = buildOrderAgreement(B, S, { [withNote.clauseKey]: HELD }, specs);
        const withIt = buildOrderAgreement(B, S, { [withNote.clauseKey]: { ...HELD, note: "fragile" } }, specs);
        expect(discloseClauseField(without.agreement, withNote.clauseKey, "grade").names).not.toContain("note");
        expect(discloseClauseField(withIt.agreement, withNote.clauseKey, "grade").names).toContain("note");
    });
});

describe("B1. a disclosure proves THE value of a field in the entry, to a reader holding only it and the signed fingerprint", () => {
    /** A disclosure from a tree a party built by hand, in the order given,
     *  under `names` it claims; the reader sees only this and the hash. */
    const handBuilt = (fields: { name: string; value: unknown }[], at: number, names = fields.map((f) => f.name)) => {
        const tree = refTreeInOrder(fields, SEED);
        const d: ClauseFieldDisclosure = {
            clause: PRIVATE.clauseKey,
            field: fields[at]!.name,
            value: fields[at]!.value,
            blinding: refHex(tree.blindings[at]!) as Hex,
            names,
            fieldProof: refPath(tree.leaves, at) as Hex[],
            clauseProof: [],
        };
        return { d, dataHash: refHex(tree.dataHash) as Hex };
    };

    it("a tree with two leaves for one name cannot be built to verify for either", () => {
        // The control: the same hand-built tree with the name once opens.
        const once = [{ name: "grade", value: "a" }, { name: "blinding", value: SEED }];
        expect(keccak256(toHex("grade")) < keccak256(toHex("blinding"))).toBe(true);
        const control = handBuilt(once, 0);
        expect(verifyClauseFieldDisclosure(control.d, control.dataHash)).toBe(true);
        const fields = [{ name: "grade", value: "a" }, { name: "grade", value: "c" }, { name: "blinding", value: SEED }];
        const first = handBuilt(fields, 0);
        const second = handBuilt(fields, 1);
        expect(first.dataHash).toBe(second.dataHash);
        expect(verifyClauseFieldDisclosure(first.d, first.dataHash)).toBe(false);
        expect(verifyClauseFieldDisclosure(second.d, second.dataHash)).toBe(false);
    });

    it("a leaf for a name outside the committed set does not verify", () => {
        const honest = discloseClauseField(built.agreement, PRIVATE.clauseKey, "grade");
        const dataHash = dataHashOf(built.agreement, PRIVATE.clauseKey);
        // The name is not in the committed list.
        const ghost = { ...honest, field: "ghost", value: "x", blinding: clauseFieldBlinding(SEED, "ghost") };
        expect(verifyClauseFieldDisclosure(ghost, dataHash)).toBe(false);
        // Added to the list, the list no longer hashes to the committed one.
        expect(verifyClauseFieldDisclosure({ ...ghost, names: [...honest.names, "ghost"] }, dataHash)).toBe(false);
        // A tree built by hand to hold a name the spec never declares opens
        // for a reader without the spec, and not for one that holds it.
        const fields = [{ name: "ghost", value: "x" }, { name: "grade", value: "b" }, { name: "lot", value: "L-7" }, { name: "blinding", value: SEED }]
            .sort((x, y) => byNameHash(x.name, y.name));
        const ghostOpen = handBuilt(fields, fields.findIndex((f) => f.name === "ghost"));
        expect(verifyClauseFieldDisclosure(ghostOpen.d, ghostOpen.dataHash)).toBe(true);
        expect(verifyClauseFieldDisclosure(ghostOpen.d, ghostOpen.dataHash, PRIVATE)).toBe(false);
    });

    it("a leaf presented at another position does not verify", () => {
        const d = discloseClauseField(built.agreement, PRIVATE.clauseKey, "lot");
        const dataHash = dataHashOf(built.agreement, PRIVATE.clauseKey);
        const i = d.names.indexOf("lot");
        // Every other order of the names: a name list out of name-hash order
        // is refused, and so is the leaf at any other place.
        const others = [[...d.names].reverse(), [d.names[1]!, d.names[0]!, d.names[2]!], [d.names[0]!, d.names[2]!, d.names[1]!]];
        for (const names of others) expect(verifyClauseFieldDisclosure({ ...d, names }, dataHash)).toBe(false);
        // The same leaf and path read as the sibling's place: the fold goes
        // the other way round, and the root differs.
        const tree = clauseFieldTree(HELD, "blinding");
        const swapped = tree.names.map((n, j) => (j === i ? tree.names[i ^ 1]! : j === (i ^ 1) ? n : tree.names[j]!));
        expect(verifyClauseFieldDisclosure({ ...d, names: swapped }, dataHash)).toBe(false);
    });

    it("an internal node presented as a leaf does not verify: the path must be exactly as long as the position asks", () => {
        // Four leaves, so every path is two siblings long.
        const four = { a: "1", c: "2", d: "3", b: SEED };
        const agreement: Agreement = { version: "a1", buyer: B, seller: S, clauses: [{ clause: PRIVATE.clauseKey, data: four, dataHashFormat: 2, blindingField: "b" }] };
        const d = discloseClauseField(agreement, PRIVATE.clauseKey, "a");
        const dataHash = dataHashOf(agreement, PRIVATE.clauseKey);
        expect(d.fieldProof).toHaveLength(2);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(true);
        // Stop one level up, as if the pair node were the leaf; or carry one
        // sibling too many.
        expect(verifyClauseFieldDisclosure({ ...d, fieldProof: d.fieldProof.slice(1) }, dataHash)).toBe(false);
        expect(verifyClauseFieldDisclosure({ ...d, fieldProof: [...d.fieldProof, d.fieldProof[0]!] }, dataHash)).toBe(false);
        // A leaf hashes twice over 128 bytes, a node once over 64: the
        // pair node above "a" is no leaf of any name and value.
        const tree = clauseFieldTree(four, "b");
        const i = tree.names.indexOf("a");
        const node = keccak256(concat(i % 2 === 0 ? [tree.leaves[i]!, tree.leaves[i + 1]!] : [tree.leaves[i - 1]!, tree.leaves[i]!]));
        expect(tree.leaves).not.toContain(node);
    });

    /** A disclosure of `grade` from a tree built by hand over `fields`,
     *  laid out in name-hash order as the format asks, so it opens for a
     *  reader without the spec. */
    const gradeFrom = (fields: { name: string; value: unknown }[]) => {
        const ordered = [...fields].sort((x, y) => byNameHash(x.name, y.name));
        return handBuilt(ordered, ordered.findIndex((f) => f.name === "grade"));
    };

    it("a reader with the spec refuses a field from a tree that also holds a name the spec never declares", () => {
        const { d, dataHash } = gradeFrom([{ name: "ghost", value: "x" }, { name: "grade", value: "b" }, { name: "lot", value: "L-7" }, { name: "blinding", value: SEED }]);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(true);
        expect(verifyClauseFieldDisclosure(d, dataHash, PRIVATE)).toBe(false);
    });

    it("a reader with the spec refuses a field from a tree that lacks a required field", () => {
        const { d, dataHash } = gradeFrom([{ name: "grade", value: "b" }, { name: "blinding", value: SEED }]);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(true);
        expect(verifyClauseFieldDisclosure(d, dataHash, PRIVATE)).toBe(false);
    });

    it("a reader with the spec refuses a field from a tree that holds no blinding leaf", () => {
        const { d, dataHash } = gradeFrom([{ name: "grade", value: "b" }, { name: "lot", value: "L-7" }]);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(true);
        expect(verifyClauseFieldDisclosure(d, dataHash, PRIVATE)).toBe(false);
        // The parser makes every blinding field required (`blindingShapeHolds`,
        // sdk/src/clauses/spec.ts), so for a parsed spec the required-field
        // check refuses this too. The verifier takes a spec view it did not
        // parse; under one whose blinding field is optional, only the check
        // that the blinding field is among the names refuses it.
        const unparsed = { ...PRIVATE, fields: PRIVATE.fields.map((f) => (f.blinding === true ? { ...f, required: false } : f)) };
        expect(verifyClauseFieldDisclosure(d, dataHash, unparsed)).toBe(false);
    });

    /** A field name's hash, as the format orders and commits the names. */
    const nameHash = (name: string) => keccak256(toHex(name));
    /** The data hash over a list of names and a field root, whether or not
     *  the root's leaves are the ones those names ask for. */
    const claimedHash = (names: string[], fieldRoot: Hex) => keccak256(concat([FIELD_TREE_DOMAIN, keccak256(concat(names.map(nameHash))), fieldRoot]));
    /** A field leaf by the stated formula, under a blinding value of any length. */
    const leafUnder = (name: string, value: unknown, blinding: Hex) =>
        keccak256(keccak256(concat([FIELD_LEAF_DOMAIN, nameHash(name), keccak256(toHex(canonicalize(value))), blinding])));

    it("a leaf for a name the committed list does not hold does not open from the last place of the tree", () => {
        const optional = (name: string) => ({ name, type: "string", required: false, disposition: "private" });
        const spec = viewOf({ ...PRIVATE_RAW(), clauseId: "test-private-two-notes", fields: [...PRIVATE_RAW().fields, optional("memo"), optional("note")] });
        const values: Record<string, unknown> = { grade: "b", lot: "L-7", memo: "m", blinding: SEED, note: "fragile" };
        const listed = ["grade", "lot", "memo", "blinding"].sort(byNameHash);
        const opening = (last: string) => {
            const held = [...listed.slice(0, 3), last].map((name) => ({ name, value: values[name] }));
            const { d } = handBuilt(held, 3, listed);
            return { d, dataHash: claimedHash(listed, refHex(refTreeInOrder(held, SEED).fieldRoot) as Hex) };
        };
        const control = opening(listed[3]!);
        expect(verifyClauseFieldDisclosure(control.d, control.dataHash)).toBe(true);
        const stray = opening("note");
        expect(stray.d.names).not.toContain(stray.d.field);
        expect(verifyClauseFieldDisclosure(stray.d, stray.dataHash)).toBe(false);
        expect(verifyClauseFieldDisclosure(stray.d, stray.dataHash, spec)).toBe(false);
    });

    it.each([
        ["out of order", [0, 2, 1]],
        ["holding a name twice, side by side", [0, 1, 1]],
        ["holding a name twice, apart", [1, 0, 1]],
    ])("a name list %s opens nothing, though it hashes to the committed one", (_what, order) => {
        const sorted = Object.keys(HELD).sort(byNameHash).map((name) => ({ name, value: HELD[name as keyof typeof HELD] }));
        const control = handBuilt(sorted, 0);
        expect(verifyClauseFieldDisclosure(control.d, control.dataHash)).toBe(true);
        const { d, dataHash } = handBuilt(order.map((i) => sorted[i]!), 0);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(false);
    });

    it.each([
        ["of no bytes", "0x" as Hex],
        ["of 2 bytes", SEED.slice(0, 6) as Hex],
        ["of 33 bytes", concat([SEED, "0x01"])],
    ])("a blinding value %s makes no leaf and opens nothing", (_what, blinding) => {
        const under = (b: Hex) => {
            const d: ClauseFieldDisclosure = { clause: PRIVATE.clauseKey, field: "grade", value: "a", blinding: b, names: ["grade"], fieldProof: [], clauseProof: [] };
            return { d, dataHash: claimedHash(d.names, leafUnder(d.field, d.value, b)) };
        };
        const control = under(SEED);
        expect(verifyClauseFieldDisclosure(control.d, control.dataHash)).toBe(true);
        expect(() => clauseFieldLeaf("grade", "a", blinding)).toThrow(/blinding value is not 32 bytes/);
        const { d, dataHash } = under(blinding);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(false);
    });

    it("a disclosure with no value opens nothing, though its tree is made over no bytes", () => {
        const { d, dataHash } = handBuilt([{ name: "grade", value: undefined }], 0);
        expect(() => clauseFieldLeaf(d.field, d.value, d.blinding)).toThrow(/has no value/);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(false);
    });

    /** `grade` in the first of two places, beside whatever sibling the root
     *  was made over. */
    const besideSibling = (sibling: Hex) => {
        const names = ["grade", "blinding"];
        const { d } = handBuilt([{ name: "grade", value: "a" }], 0, names);
        const leaf = clauseFieldLeaf(d.field, d.value, d.blinding);
        return { d: { ...d, fieldProof: [sibling] }, dataHash: claimedHash(names, keccak256(concat([leaf, sibling]))) };
    };

    it.each([
        ["no bytes", "0x" as Hex],
        ["2 bytes", SEED.slice(0, 6) as Hex],
        ["64 bytes", concat([SEED, SEED])],
    ])("a sibling of %s on the path opens nothing, though the root was made over it", (_what, sibling) => {
        const control = besideSibling(SEED);
        expect(verifyClauseFieldDisclosure(control.d, control.dataHash)).toBe(true);
        const { d, dataHash } = besideSibling(sibling);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(false);
    });

    it.each([
        ["an empty object", {}],
        ["a number", 5],
    ])("a path that is %s, with no length, opens nothing", (_what, fieldProof) => {
        const { d, dataHash } = handBuilt([{ name: "grade", value: "a" }], 0);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(true);
        expect(verifyClauseFieldDisclosure({ ...d, fieldProof: fieldProof as unknown as Hex[] }, dataHash)).toBe(false);
    });

    it("a path that is an object holding the sibling, with no length, opens nothing", () => {
        const { d, dataHash } = besideSibling(SEED);
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(true);
        expect(verifyClauseFieldDisclosure({ ...d, fieldProof: { 0: SEED } as unknown as Hex[] }, dataHash)).toBe(false);
    });

    it.each([
        ["the number 5", "\u0005", 5],
        ["true", "\u0001", true],
    ])("a name list holding %s opens nothing, though it hashes as the committed name does", (_what, name, listed) => {
        const fields = [{ name, value: "x" }, { name: "grade", value: "a" }].sort((x, y) => byNameHash(x.name, y.name));
        const { d, dataHash } = handBuilt(fields, fields.findIndex((f) => f.name === "grade"));
        expect(verifyClauseFieldDisclosure(d, dataHash)).toBe(true);
        const names = d.names.map((n) => (n === name ? listed : n)) as string[];
        expect(verifyClauseFieldDisclosure({ ...d, names }, dataHash)).toBe(false);
    });

    it("a reader with a spec marked as signing an empty set refuses a field said to be signed under it", () => {
        const d = discloseClauseField(built.agreement, PRIVATE.clauseKey, "grade");
        const dataHash = dataHashOf(built.agreement, PRIVATE.clauseKey);
        const empty = { ...PRIVATE, emptyAnchor: true as const };
        expect(verifyClauseFieldDisclosure(d, dataHash, PRIVATE)).toBe(true);
        expect(verifyClauseFieldDisclosure(d, dataHash, empty)).toBe(false);
        expect(verifyClauseFieldInAgreement(d, built.checkoutHash, empty)).toBe(false);
    });

    it("a reader with the spec accepts a field whose name sorts before the blinding field's", () => {
        const address = { name: "address", type: "string", required: true, disposition: "private" };
        const spec = viewOf({ ...PRIVATE_RAW(), clauseId: "test-private-address", fields: [...PRIVATE_RAW().fields, address] });
        const data = { ...HELD, address: "1 Quay" };
        const { agreement, checkoutHash } = buildOrderAgreement(B, S, { [spec.clauseKey]: data }, specSourceWithRegistrations(SPECS, [spec]));
        const d = discloseClauseField(agreement, spec.clauseKey, "address");
        expect(verifyClauseFieldDisclosure(d, dataHashOf(agreement, spec.clauseKey), spec)).toBe(true);
        expect(verifyClauseFieldInAgreement(d, checkoutHash, spec)).toBe(true);
    });

    it("keeps a field whose value is null among the names, so its hash is not the hash of the set without it", () => {
        const tree = clauseFieldTree({ grade: null, blinding: SEED }, "blinding");
        expect(tree.names).toEqual(["grade", "blinding"].sort(byNameHash));
        expect(tree.dataHash).not.toBe(clauseFieldTree({ blinding: SEED }, "blinding").dataHash);
    });
});

describe("m-3. the second implementation reproduces every value of the frozen vectors", () => {
    it.each(fixture.vectors.map((v) => [v.label, v] as const))("%s", (_label, v) => {
        const ref = refFieldTree(v.data, v.blindingField);
        for (const key of ["names", "nameHashes", "blindings", "valueHashes", "leaves", "fieldRoot", "namesHash", "dataHash", "paths"] as const) {
            expect(ref[key], key).toEqual(v[key]);
        }
    });
});

describe("2. a disclosed field's siblings cannot be confirmed by hashing guesses", () => {
    const draw = () => buildOrderAgreement(B, S, { [FLAG.clauseKey]: withClauseBlinding(SPECS, FLAG.clauseKey, { hazardous: true, grade: "a" }) }, SPECS);

    it("a boolean and a small enumeration give a different leaf at every commitment", () => {
        const one = draw();
        const two = draw();
        for (const field of ["hazardous", "grade"]) {
            const a = discloseClauseField(one.agreement, FLAG.clauseKey, field);
            const b = discloseClauseField(two.agreement, FLAG.clauseKey, field);
            expect(a.value).toEqual(b.value);
            expect(a.blinding).not.toBe(b.blinding);
            expect(clauseFieldLeaf(field, a.value, a.blinding)).not.toBe(clauseFieldLeaf(field, b.value, b.blinding));
        }
        expect(one.checkoutHash).not.toBe(two.checkoutHash);
    });

    it("given one field disclosed, no guess of a sibling's value rebuilds that sibling's leaf", () => {
        const { agreement } = draw();
        const shown = discloseClauseField(agreement, FLAG.clauseKey, "grade");
        const held = discloseClauseField(agreement, FLAG.clauseKey, "hazardous");
        const heldLeaf = clauseFieldLeaf("hazardous", true, held.blinding).toLowerCase();
        const dataHash = dataHashOf(agreement, FLAG.clauseKey);
        expect(verifyClauseFieldDisclosure(held, dataHash)).toBe(true);
        expect(verifyClauseFieldDisclosure(shown, dataHash)).toBe(true);
        const zero = `0x${"00".repeat(32)}` as Hex;
        const one = `0x${"00".repeat(31)}01` as Hex;
        const candidates: Hex[] = [shown.blinding, one, clauseFieldBlinding(one, "hazardous"), clauseFieldBlinding(shown.blinding, "hazardous"), zero];
        for (const guess of [true, false]) {
            for (const b of candidates) {
                expect(clauseFieldLeaf("hazardous", guess, b).toLowerCase()).not.toBe(heldLeaf);
            }
        }
    });
});

describe("M2. two entries built from the same input data never share a per-field blinding value", () => {
    const PRESET = `0x${"5a".repeat(32)}` as Hex;
    const input = { hazardous: true, grade: "a", blinding: PRESET };

    it("the committed set's fill draws its own seed over one the input carries", () => {
        const one = buildOrderAgreement(B, S, { [FLAG.clauseKey]: withClauseBlinding(SPECS, FLAG.clauseKey, input) }, SPECS);
        const two = buildOrderAgreement(B, S, { [FLAG.clauseKey]: withClauseBlinding(SPECS, FLAG.clauseKey, input) }, SPECS);
        for (const field of ["hazardous", "grade"]) {
            const a = discloseClauseField(one.agreement, FLAG.clauseKey, field).blinding;
            const b = discloseClauseField(two.agreement, FLAG.clauseKey, field).blinding;
            expect(a).not.toBe(b);
            expect(a).not.toBe(clauseFieldBlinding(PRESET, field));
        }
    });

    it("an offer built from data that carries a seed draws its own", async () => {
        const BUYER = privateKeyToAccount(ANVIL_KEYS[0]);
        const wallet = createWalletClient({ account: BUYER, transport: http("http://localhost:0") });
        const processDesign = hydrateAuthored({ agreements: [{ id: "agreement-0", clauses: { [COMMERCE_KEY]: {}, [FLAG.clauseKey]: {} }, follows: [] }] });
        const params = {
            processDesign, seller: S, token: "0xcccccccccccccccccccccccccccccccccccccccc" as Hex, payment: 1000n, chainId: CHAIN_ID,
            core: "0x000000000000000000000000000000000000c0de" as Hex, deadline: 1_900_000_000n, specs: SPECS,
            overrides: { [COMMERCE_KEY]: COMMERCE, [FLAG.clauseKey]: input },
        };
        const one = await buildBuyerOffer(wallet, params);
        const two = await buildBuyerOffer(wallet, params);
        const a = discloseClauseField(one.agreement, FLAG.clauseKey, "grade").blinding;
        const b = discloseClauseField(two.agreement, FLAG.clauseKey, "grade").blinding;
        expect(a).not.toBe(b);
        expect(a).not.toBe(clauseFieldBlinding(PRESET, "grade"));
    });
});

describe("3. a wrong value, a wrong blinding value or a wrong path does not recompute the hash", () => {
    const other = buildOrderAgreement(B, S, { [PRIVATE.clauseKey]: { grade: "b", lot: "L-7", blinding: `0x${"cd".repeat(32)}` } }, SPECS);
    const d = discloseClauseField(built.agreement, PRIVATE.clauseKey, "grade");
    const dataHash = dataHashOf(built.agreement, PRIVATE.clauseKey);

    it("a wrong value", () => {
        for (const grade of ["a", "c", "B", ["b"], null]) {
            expect(verifyClauseFieldDisclosure({ ...d, value: grade }, dataHash)).toBe(false);
            expect(verifyClauseFieldInAgreement({ ...d, value: grade }, built.checkoutHash)).toBe(false);
        }
    });

    it("a wrong blinding value", () => {
        for (const blinding of [clauseFieldBlinding(SEED, "lot"), clauseFieldBlinding(`0x${"cd".repeat(32)}`, "grade"), SEED, "0x1234" as Hex]) {
            expect(verifyClauseFieldDisclosure({ ...d, blinding }, dataHash)).toBe(false);
            expect(verifyClauseFieldInAgreement({ ...d, blinding }, built.checkoutHash)).toBe(false);
        }
    });

    it("a wrong path, a wrong name or a wrong clause", () => {
        const fromOther = discloseClauseField(other.agreement, PRIVATE.clauseKey, "grade");
        expect(verifyClauseFieldDisclosure({ ...d, fieldProof: fromOther.fieldProof }, dataHash)).toBe(false);
        expect(verifyClauseFieldDisclosure({ ...d, fieldProof: d.fieldProof.slice(1) }, dataHash)).toBe(false);
        expect(verifyClauseFieldDisclosure({ ...d, fieldProof: [...d.fieldProof].reverse() }, dataHash)).toBe(false);
        expect(verifyClauseFieldInAgreement({ ...d, clauseProof: fromOther.clauseProof }, built.checkoutHash)).toBe(false);
        expect(verifyClauseFieldInAgreement({ ...d, field: "lot" }, built.checkoutHash)).toBe(false);
        expect(verifyClauseFieldInAgreement({ ...d, clause: COMMERCE_KEY }, built.checkoutHash)).toBe(false);
    });
});

describe("m2, m3, m5. what the tree and the verifiers refuse", () => {
    it("a name that is not well-formed UTF-16 makes no tree and opens no disclosure, since two such names hash alike", () => {
        expect(keccak256(toHex("\uD800"))).toBe(keccak256(toHex("\uD801")));
        expect(() => clauseFieldTree({ "\uD800": "x", blinding: SEED }, "blinding")).toThrow(/lone UTF-16 surrogate/);
        const d = discloseClauseField(built.agreement, PRIVATE.clauseKey, "grade");
        expect(verifyClauseFieldDisclosure({ ...d, names: [...d.names, "\uD800"] }, dataHashOf(built.agreement, PRIVATE.clauseKey))).toBe(false);
    });

    it("a zero seed makes no tree, wherever the tree is built", () => {
        const zero = `0x${"00".repeat(32)}`;
        expect(() => clauseFieldTree({ grade: "b", blinding: zero }, "blinding")).toThrow(/zero/);
        expect(() => hashClauseData({ clause: PRIVATE.clauseKey, data: { grade: "b", blinding: zero }, dataHashFormat: 2, blindingField: "blinding" })).toThrow(/zero/);
    });

    it("handed the spec, a verifier refuses an undeclared name, the blinding field and a value the field's type refuses", () => {
        const dataHash = dataHashOf(built.agreement, PRIVATE.clauseKey);
        const d = discloseClauseField(built.agreement, PRIVATE.clauseKey, "grade");
        expect(verifyClauseFieldDisclosure(d, dataHash, PRIVATE)).toBe(true);
        // A tree built by hand under the spec's names with a value its type refuses.
        const bad = { grade: "z", lot: "L-7", blinding: SEED };
        const agreement: Agreement = { version: "a1", buyer: B, seller: S, clauses: [{ clause: PRIVATE.clauseKey, data: bad, dataHashFormat: 2, blindingField: "blinding" }] };
        const zd = discloseClauseField(agreement, PRIVATE.clauseKey, "grade");
        expect(verifyClauseFieldDisclosure(zd, dataHashOf(agreement, PRIVATE.clauseKey))).toBe(true);
        expect(verifyClauseFieldDisclosure(zd, dataHashOf(agreement, PRIVATE.clauseKey), PRIVATE)).toBe(false);
        // The blinding field, opened by hand.
        const tree = clauseFieldTree(HELD, "blinding");
        const i = tree.names.indexOf("blinding");
        const opened: ClauseFieldDisclosure = { ...d, field: "blinding", value: SEED, blinding: clauseFieldBlinding(SEED, "blinding"), fieldProof: refPath(tree.leaves.map((l) => Uint8Array.from(Buffer.from(l.slice(2), "hex"))), i) as Hex[] };
        expect(verifyClauseFieldDisclosure(opened, dataHash)).toBe(true);
        expect(verifyClauseFieldDisclosure(opened, dataHash, PRIVATE)).toBe(false);
        // A spec with another set of names than the tree's.
        expect(verifyClauseFieldDisclosure(d, dataHash, FLAG)).toBe(false);
    });
});

describe("5. the sign gate holds a private clause to the field tree, and a public one to its bytes", () => {
    const COMMITMENT = {
        processId: `0x${"00".repeat(32)}`,
        buyer: B,
        seller: S,
        token: "0x000000000000000000000000000000000000dead",
        payment: 1000n,
        runningTotal: 1000n,
        salt: 1n,
        commitDeadline: 9999999999n,
    } as unknown as Commitment;
    const gate = (agreement: Agreement) => {
        let root: Hex = `0x${"00".repeat(32)}`;
        try { root = computeCheckoutHash(agreement); } catch { /* the material does not hash */ }
        return validateCommitmentAgreement(agreement, root, SPECS, { ...COMMITMENT, checkoutHash: root }, null);
    };
    const swap = (agreement: Agreement, key: Hex, entry: AgreementClause): Agreement =>
        ({ ...agreement, clauses: agreement.clauses.map((c) => (c.clause === key ? entry : c)) });

    it("passes the agreement the builder makes", () => {
        expect(gate(built.agreement).issues).toEqual([]);
    });

    it("refuses a private entry hashed as the whole set, a field tree on a public clause, and another blinding field", () => {
        const asWhole = swap(built.agreement, PRIVATE.clauseKey, { clause: PRIVATE.clauseKey, data: HELD });
        expect(gate(asWhole).issues).toContainEqual(expect.objectContaining({ clause: PRIVATE.clauseKey, path: "dataHashFormat" }));
        const publicTree = swap(built.agreement, COMMERCE_KEY, { clause: COMMERCE_KEY, data: COMMERCE, dataHashFormat: 2, blindingField: "lineItems" });
        expect(gate(publicTree).issues).toContainEqual(expect.objectContaining({ clause: COMMERCE_KEY, path: "dataHashFormat" }));
        const otherSeed = swap(built.agreement, PRIVATE.clauseKey, { clause: PRIVATE.clauseKey, data: { ...HELD, lot: SEED }, dataHashFormat: 2, blindingField: "lot" });
        expect(gate(otherSeed).issues).toContainEqual(expect.objectContaining({ clause: PRIVATE.clauseKey, path: "blindingField" }));
    });

    it("refuses material that makes no field tree", () => {
        const entry = entryOf(built.agreement, PRIVATE.clauseKey);
        expect(() => hashClauseData({ ...entry, blindingField: undefined })).toThrow(/names its blinding field/);
        expect(() => hashClauseData({ ...entry, dataHashFormat: 3 as unknown as 2 })).toThrow(/no other format/);
        expect(() => hashClauseData({ ...entry, blindingField: "lot" })).toThrow(/not a 32-byte hex value/);
        expect(() => hashClauseData({ ...entry, blindingField: "missing" })).toThrow(/no value for its blinding field/);
        expect(() => hashClauseData({ clause: entry.clause, dataHash: hashClauseData(entry), dataHashFormat: 2, blindingField: "blinding" })).toThrow(/fingerprint alone/);
    });

    it("an entry whose blinding value is not yet drawn stays a draft the gate refuses, and the builder does not throw", () => {
        const draft = buildOrderAgreement(B, S, { [PRIVATE.clauseKey]: {} }, SPECS);
        expect(draft.agreement.clauses[0]).toEqual({ clause: PRIVATE.clauseKey, data: {} });
        expect(gate(draft.agreement).ok).toBe(false);
    });
});
