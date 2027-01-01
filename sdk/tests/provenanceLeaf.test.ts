/**
 * provenanceLeaf.test.ts — the agreement format's reserved leaf. An agreement
 * names the registered agreement and the registered process design it instantiates
 * through one leaf whose key is a constant of the format
 * (`PROVENANCE_LEAF_KEY`) and whose bytes are reproduced from the two keys —
 * never a clause, never a registry read.
 */
import { keccak256, toHex, concat } from "viem";
import { describe, expect, it } from "vitest";
import {
    PROVENANCE_LEAF_KEY,
    PROVENANCE_LEAF_LABEL,
    agreementLeaves,
    buildProvenanceInclusionProof,
    buildSignedClauseInclusionProof,
    computeCheckoutHash,
    computeProvenanceLeaf,
    computeClauseLeaf,
    provenanceLeafBytes,
    provenanceContentRef,
    provenanceLeafAttestation,
    decodeProvenanceContent,
    verifyInclusionProof,
    type Agreement,
} from "../src/agreement.js";
import { labelHash, upperHex } from "./hex.js";
import { utf8Hex } from "./independentMerkle.js";


const COMPOSITION = "0x1111111111111111111111111111111111111111111111111111111111111111" as const;
const AGREEMENT = "0x2222222222222222222222222222222222222222222222222222222222222222" as const;
const bare: Agreement = {
    version: "a1",
    buyer: "0x0000000000000000000000000000000000000001",
    seller: "0x0000000000000000000000000000000000000002",
    clauses: [
        { clause: labelHash("figaro-commerce"), data: { payment: "10", token: "0x00" } },
        { clause: labelHash("figaro-modalities"), data: { modality: "pickup" } },
    ],
};
const withDesign: Agreement = { ...bare, provenance: { agreementHash: AGREEMENT, processDesignHash: COMPOSITION } };

describe("the reserved provenance leaf", () => {
    it("keys on the hash of the label, a shape no registered clause key can take", () => {
        expect(PROVENANCE_LEAF_KEY).toBe(keccak256(toHex(PROVENANCE_LEAF_LABEL)));
    });

    it("commits exactly the bytes a reader reproduces: both keys, lowercase, canonical JSON", () => {
        expect(provenanceLeafBytes(upperHex(AGREEMENT), upperHex(COMPOSITION))).toBe(
            utf8Hex(`{"agreementHash":"${AGREEMENT}","processDesignHash":"${COMPOSITION}"}`),
        );
        expect(computeProvenanceLeaf(AGREEMENT, COMPOSITION)).toBe(
            keccak256(keccak256(concat([PROVENANCE_LEAF_KEY, keccak256(provenanceLeafBytes(AGREEMENT, COMPOSITION))]))),
        );
        // The two keys are not interchangeable.
        expect(computeProvenanceLeaf(COMPOSITION, AGREEMENT)).not.toBe(computeProvenanceLeaf(AGREEMENT, COMPOSITION));
    });

    it("enters the root: an agreement that names its design hashes differently from the same terms without one", () => {
        expect(computeCheckoutHash(withDesign)).not.toBe(computeCheckoutHash(bare));
        expect(agreementLeaves(withDesign)).toHaveLength(3);
        expect(agreementLeaves(withDesign)).toContain(computeProvenanceLeaf(AGREEMENT, COMPOSITION));
    });

    it("is provable under the signed root, beside every clause's own proof", () => {
        const root = computeCheckoutHash(withDesign);
        const { leaf, proof } = buildProvenanceInclusionProof(withDesign);
        expect(leaf).toBe(computeProvenanceLeaf(AGREEMENT, COMPOSITION));
        expect(verifyInclusionProof(root, leaf, proof)).toBe(true);
        // A wrong agreement hash in the provenance bytes derives a leaf that is not in the tree.
        expect(verifyInclusionProof(root, computeProvenanceLeaf(`0x${"33".repeat(32)}`, COMPOSITION), proof)).toBe(false);
        const clauseEntry = buildSignedClauseInclusionProof(withDesign, labelHash("figaro-commerce"));
        expect(clauseEntry.leaf).toBe(computeClauseLeaf(withDesign.clauses[0]));
        expect(verifyInclusionProof(root, clauseEntry.leaf, clauseEntry.proof)).toBe(true);
    });

    it("refuses a provenance key that is not 32 bytes, as a bytes32 does", () => {
        expect(() => provenanceLeafBytes("0x1234", COMPOSITION)).toThrow(/agreementHash is not a 32-byte/);
        expect(() => provenanceLeafBytes(AGREEMENT, "0x1234")).toThrow(/processDesignHash is not a 32-byte/);
        expect(() => computeCheckoutHash({ ...bare, provenance: { agreementHash: AGREEMENT, processDesignHash: "0xzz" } })).toThrow(/32-byte/);
    });

    it("refuses to prove a design the agreement does not name", () => {
        expect(() => buildProvenanceInclusionProof(bare)).toThrow(/names no process design/);
    });
});

describe("attesting the provenance leaf", () => {
    it("hands the existing attest helpers the reserved key, the leaf's fingerprint, its proof and its content ref", () => {
        const inputs = provenanceLeafAttestation(withDesign);
        expect(inputs.clauseId).toBe(PROVENANCE_LEAF_KEY);
        expect(inputs.clauseDataHash).toBe(keccak256(provenanceLeafBytes(AGREEMENT, COMPOSITION)));
        expect(inputs.contentRef).toBe(inputs.clauseDataHash);
        expect(inputs.contentRef).toBe(provenanceContentRef(AGREEMENT, COMPOSITION));
        expect(inputs.stage).toBe(0);
        // The coordinator's leaf shape over (clauseId, clauseDataHash) opens against the signed root.
        const leaf = keccak256(keccak256(concat([inputs.clauseId, inputs.clauseDataHash])));
        expect(verifyInclusionProof(computeCheckoutHash(withDesign), leaf, inputs.proof)).toBe(true);
    });

    it("refuses an agreement that names no process design", () => {
        expect(() => provenanceLeafAttestation(bare)).toThrow(/names no process design/);
    });

    it("decodes the leaf's bytes back to both keys only when they are the format's bytes exactly", () => {
        expect(decodeProvenanceContent(provenanceLeafBytes(AGREEMENT, COMPOSITION)))
            .toEqual({ agreementHash: AGREEMENT, processDesignHash: COMPOSITION });
        expect(decodeProvenanceContent(utf8Hex(`{ "agreementHash": "${AGREEMENT}", "processDesignHash": "${COMPOSITION}" }`))).toBeNull();
        expect(decodeProvenanceContent(utf8Hex(`{"agreementHash":"0x${"AB".repeat(32)}","processDesignHash":"${COMPOSITION}"}`))).toBeNull();
        // The single-key bytes, and the keys in the wrong order, are not the format's.
        expect(decodeProvenanceContent(utf8Hex(`{"processDesignHash":"${COMPOSITION}"}`))).toBeNull();
        expect(decodeProvenanceContent(utf8Hex(`{"processDesignHash":"${COMPOSITION}","agreementHash":"${AGREEMENT}"}`))).toBeNull();
        expect(decodeProvenanceContent(utf8Hex("not json"))).toBeNull();
        expect(decodeProvenanceContent("0xzz" as `0x${string}`)).toBeNull();
        // The right bytes under another prefix are no hex of the SDK's.
        expect(decodeProvenanceContent(provenanceLeafBytes(AGREEMENT, COMPOSITION).replace("0x", "0X") as `0x${string}`)).toBeNull();
        // Whole bytes that are no UTF-8 are refused too, never thrown on.
        expect(decodeProvenanceContent("0xff")).toBeNull();
    });
});
