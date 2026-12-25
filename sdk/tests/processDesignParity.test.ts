/**
 * Process design parity vectors — the cross-language lock for the composition tree
 * and the two-key provenance leaf.
 *
 * The SDK builds a process design's `processDesignHash` (the merkle root over its
 * agreement leaves and its process design clauses leaf), each agreement's
 * membership proof, and the provenance leaf every instantiated order
 * carries. `AttestationCoordinator` opens the provenance leaf under the
 * signed root when a party attests to it; the guest does the same on the
 * batch path. This file freezes SDK-built bytes, leaves, roots
 * and proofs into `test/fixtures/process-design-vectors.json`. The Solidity and
 * Rust parity tests read its agreements and provenance leaves. The process
 * design's own tree (its root, entry leaves, agreement bytes, membership
 * proofs and process design clauses leaf) is read by no contract and no proof program
 * (`prover/lib/tests/merkle_parity.rs` says so): for that half the frozen
 * file is a regression lock on the SDK's output, and the independent
 * rebuild below is the check that it follows the published format.
 *
 *   1. Regenerate the fixture on `HARVEST_PROCESS_DESIGN_VECTORS=1`.
 *   2. Otherwise, assert the SDK still reproduces the frozen bytes.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { keccak256, toHex, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { clauseLeaf, keccakHex, ozVerify, rootOf, utf8Hex } from "./independentMerkle.js";
import {
    computeProcessLeaf,
    PROCESS_DESIGN_CLAUSES_LEAF_KEY,
    agreementHashOf,
    buildRegisteredClauseInclusionProof,
    buildAgreementInclusionProof,
    agreementLeafBytes,
    processDesignHashOf,
    type ProcessDesign,
    type RegisteredAgreement,
} from "../src/process.js";
import {
    hashClauseData,
    PROVENANCE_LEAF_KEY,
    canonicalize,
    computeProvenanceLeaf,
    provenanceContentRef,
    provenanceLeafBytes,
} from "../src/agreement.js";
import {
    PROCESS_DESIGN_ONE, PROCESS_DESIGN_THREE, PROCESS_DESIGN_TWO, REGISTERED_DESIGN, REGISTERED_ONE, REGISTERED_THREE,
} from "./processDesignVectors.js";
import { writeHarvestedFixture } from "./harvest.js";

const FIXTURE_PATH = path.resolve(__dirname, "../../test/fixtures/process-design-vectors.json");

const utf8 = (hex: Hex): string => Buffer.from(hex.slice(2), "hex").toString("utf8");

const SHAPE =
    "agreements[]: { label, agreementHash, clauses[] } — clauses[j]: { clauseKey, fillsBytes, fillsHash, leaf, " +
    "membershipProof }: fillsBytes is the canonical JSON of the designer's fills for that clause, fillsHash = " +
    "keccak256(fillsBytes), leaf = keccak256(keccak256(clauseKey ‖ fillsHash)), membershipProof is the sorted-pair " +
    "proof of leaf under agreementHash, and agreementHash is the sorted-pair merkle root over every clause leaf " +
    "(a one-clause agreement's hash is its leaf). processDesigns[]: { label, processDesignHash, entries[], terms|null }. " +
    "slots[i]: { id, agreementHash, agreementBytes, agreementContentHash, leaf, membershipProof, provenance } — " +
    "agreementBytes is the canonical JSON {\"agreement\":i,\"clauses\":{…},\"follows\":[…]} (follows: the labels of the entries this one follows, [] on the root), agreementContentHash = keccak256(agreementBytes), " +
    "leaf = keccak256(keccak256(processLeafDomain ‖ agreementHash ‖ agreementContentHash)) with processLeafDomain = keccak256(\"figaro-process-design-leaf\"), the process design tree's own leaf shape (the process design clauses leaf takes it too), membershipProof is the sorted-pair proof of leaf " +
    "under processDesignHash. terms: { leafKey (keccak256(\"figaro-process-design-clauses\")), termsBytes (canonical JSON of " +
    "processDesignClauses), clauseDataHash, leaf } or null when no clause that binds the whole process design is composed. " +
    "provenance: { leafKey (keccak256(\"figaro-agreement-provenance\")), agreementHash, processDesignHash, clauseData " +
    "(canonical JSON {\"agreementHash\":\"0x…\",\"processDesignHash\":\"0x…\"}, lowercase hex), clauseDataHash = " +
    "keccak256(clauseData), leaf = keccak256(keccak256(leafKey ‖ clauseDataHash)) }. processDesignHash is the " +
    "sorted-pair merkle root over every entry leaf and the process design clauses leaf; a one-leaf tree's root is its leaf.";

function agreementVector(label: string, composed: RegisteredAgreement) {
    return {
        label,
        agreementHash: agreementHashOf(composed),
        clauses: Object.entries(composed.clauses).map(([clauseKey, fills]) => {
            const { leaf, proof, fillsHash } = buildRegisteredClauseInclusionProof(composed, clauseKey as Hex);
            return { clauseKey, fillsBytes: canonicalize(fills), fillsHash, leaf, membershipProof: proof };
        }),
    };
}

function processDesignVector(label: string, processDesign: ProcessDesign) {
    const processDesignHash = processDesignHashOf(processDesign);
    const terms = processDesign.processDesignClauses && Object.keys(processDesign.processDesignClauses).length > 0
        ? (() => {
            const termsBytes = canonicalize(processDesign.processDesignClauses);
            return {
                leafKey: PROCESS_DESIGN_CLAUSES_LEAF_KEY,
                termsBytes,
                clauseDataHash: keccak256(toHex(termsBytes)),
                leaf: computeProcessLeaf(PROCESS_DESIGN_CLAUSES_LEAF_KEY, hashClauseData({ clause: PROCESS_DESIGN_CLAUSES_LEAF_KEY, data: processDesign.processDesignClauses })),
            };
        })()
        : null;
    return {
        label,
        processDesignHash,
        agreements: processDesign.agreements.map((entry, i) => {
            const { leaf, proof, agreementContentHash } = buildAgreementInclusionProof(processDesign, i);
            const clauseData = utf8(provenanceLeafBytes(entry.agreementHash, processDesignHash));
            return {
                id: entry.id,
                agreementHash: entry.agreementHash,
                agreementBytes: utf8(agreementLeafBytes(entry, i)),
                agreementContentHash,
                leaf,
                membershipProof: proof,
                provenance: {
                    leafKey: PROVENANCE_LEAF_KEY,
                    agreementHash: entry.agreementHash,
                    processDesignHash,
                    clauseData,
                    clauseDataHash: provenanceContentRef(entry.agreementHash, processDesignHash),
                    leaf: computeProvenanceLeaf(entry.agreementHash, processDesignHash),
                },
            };
        }),
        terms,
    };
}

function build() {
    return {
        shape: SHAPE,
        agreements: [
            agreementVector("three-clauses", REGISTERED_THREE),
            agreementVector("one-clause", REGISTERED_ONE),
            agreementVector("the-design", REGISTERED_DESIGN),
        ],
        processDesigns: [
            processDesignVector("one-agreement", PROCESS_DESIGN_ONE),
            processDesignVector("two-agreements", PROCESS_DESIGN_TWO),
            processDesignVector("three-entries-a-parent-edge-and-terms", PROCESS_DESIGN_THREE),
        ],
    };
}

describe("Process design parity vectors — the composition tree's lock", () => {
    if (process.env.HARVEST_PROCESS_DESIGN_VECTORS === "1") {
        it("regenerates test/fixtures/process-design-vectors.json", () => {
            writeHarvestedFixture(FIXTURE_PATH, `${JSON.stringify(build(), null, 4)}\n`);
        });
        return;
    }

    it("the SDK reproduces the frozen fixture byte-for-byte", () => {
        expect(existsSync(FIXTURE_PATH), "fixture missing — harvest with HARVEST_PROCESS_DESIGN_VECTORS=1").toBe(true);
        const frozen = readFileSync(FIXTURE_PATH, "utf8");
        expect(`${JSON.stringify(build(), null, 4)}\n`).toBe(frozen);
    });

    it("every frozen value is rebuilt from its bytes by an independent implementation of the format", () => {
        // Each value is recomputed from the frozen bytes with
        // tests/independentMerkle.ts, a few lines over @noble/hashes that
        // share no code with the SDK. The agreement half and the provenance
        // leaf are also read by MerkleParityTest.t.sol and merkle_parity.rs;
        // the process design's own tree is read by no contract and no proof
        // program, so this rebuild is the only check of it outside the SDK.
        const frozen = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
        const domain = keccakHex(utf8Hex("figaro-process-design-leaf"));
        const designLeaf = (key: string, dataHash: string) => keccakHex(keccakHex(domain, key, dataHash));
        for (const a of frozen.agreements) {
            for (const c of a.clauses) {
                expect(keccakHex(utf8Hex(c.fillsBytes))).toBe(c.fillsHash);
                expect(clauseLeaf(c.clauseKey, c.fillsHash)).toBe(c.leaf);
                expect(ozVerify(a.agreementHash, c.leaf, c.membershipProof)).toBe(true);
            }
            expect(rootOf(a.clauses.map((c: { leaf: Hex }) => c.leaf))).toBe(a.agreementHash);
        }
        for (const design of frozen.processDesigns) {
            for (const entry of design.agreements) {
                expect(keccakHex(utf8Hex(entry.agreementBytes))).toBe(entry.agreementContentHash);
                expect(designLeaf(entry.agreementHash, entry.agreementContentHash)).toBe(entry.leaf);
                expect(ozVerify(design.processDesignHash, entry.leaf, entry.membershipProof)).toBe(true);
                expect(entry.provenance.leafKey).toBe(keccakHex(utf8Hex("figaro-agreement-provenance")));
                expect(keccakHex(utf8Hex(entry.provenance.clauseData))).toBe(entry.provenance.clauseDataHash);
                expect(clauseLeaf(entry.provenance.leafKey, entry.provenance.clauseDataHash)).toBe(entry.provenance.leaf);
            }
            const leaves = [...design.agreements.map((entry: { leaf: Hex }) => entry.leaf), ...(design.terms ? [design.terms.leaf] : [])];
            expect(rootOf(leaves)).toBe(design.processDesignHash);
        }
        // The process designs that compose terms of their own: each process design clauses leaf is
        // rebuilt from its bytes. The fixture holds at least one.
        const withTerms = frozen.processDesigns.filter((design: { terms?: unknown }) => design.terms);
        expect(withTerms.length).toBeGreaterThan(0);
        for (const design of withTerms) {
            expect(design.terms.leafKey).toBe(keccakHex(utf8Hex("figaro-process-design-clauses")));
            expect(keccakHex(utf8Hex(design.terms.termsBytes))).toBe(design.terms.clauseDataHash);
            expect(designLeaf(design.terms.leafKey, design.terms.clauseDataHash)).toBe(design.terms.leaf);
        }
    });
});
