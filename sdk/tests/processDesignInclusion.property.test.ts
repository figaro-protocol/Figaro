/**
 * Property tests for the composition tree and the agreement hash: every agreement
 * own membership proof verifies under its own process design's root and under
 * no other; every composed clause's proof verifies under its own agreement
 * hash and under no other; the agreement hash ignores editorial prose and
 * moves with any clause value; the two-key provenance bytes decode back to
 * their keys.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
    agreementHashOf,
    buildRegisteredClauseInclusionProof,
    buildAgreementInclusionProof,
    processDesignHashOf,
} from "../src/process.js";
import { decodeProvenanceContent, provenanceLeafBytes } from "../src/agreement.js";
import { ozVerify } from "./independentMerkle.js";
import { bytes32Arb, registeredAgreementArb, processDesignArb } from "./propertyArbs.js";

describe("the composition tree", () => {
    it("every agreement's membership proof verifies under its process design's root", () => {
        fc.assert(fc.property(processDesignArb, (processDesign) => {
            const root = processDesignHashOf(processDesign);
            processDesign.agreements.forEach((_, i) => {
                const { leaf, proof } = buildAgreementInclusionProof(processDesign, i);
                expect(ozVerify(root, leaf, proof)).toBe(true);
            });
        }));
    });

    it("an agreement's proof does not verify under a different process design's root", () => {
        fc.assert(fc.property(processDesignArb, processDesignArb, (a, b) => {
            const rootA = processDesignHashOf(a);
            const rootB = processDesignHashOf(b);
            fc.pre(rootA !== rootB);
            const { leaf, proof } = buildAgreementInclusionProof(a, 0);
            expect(ozVerify(rootB, leaf, proof)).toBe(false);
        }));
    });

    it("editorial prose never moves the root", () => {
        fc.assert(fc.property(processDesignArb, fc.string(), (processDesign, name) => {
            expect(processDesignHashOf({ ...processDesign, name } as typeof processDesign)).toBe(processDesignHashOf(processDesign));
        }));
    });
});

describe("the agreement hash", () => {
    it("every composed clause's membership proof verifies under the agreement hash", () => {
        fc.assert(fc.property(registeredAgreementArb, (doc) => {
            const key = agreementHashOf(doc);
            for (const clauseKey of Object.keys(doc.clauses) as `0x${string}`[]) {
                const { leaf, proof } = buildRegisteredClauseInclusionProof(doc, clauseKey);
                expect(ozVerify(key, leaf, proof)).toBe(true);
            }
        }));
    });

    it("a clause's proof does not verify under a different agreement's hash", () => {
        fc.assert(fc.property(registeredAgreementArb, registeredAgreementArb, (a, b) => {
            const keyA = agreementHashOf(a);
            const keyB = agreementHashOf(b);
            fc.pre(keyA !== keyB);
            const [first] = Object.keys(a.clauses) as `0x${string}`[];
            const { leaf, proof } = buildRegisteredClauseInclusionProof(a, first);
            expect(ozVerify(keyB, leaf, proof)).toBe(false);
        }));
    });

    it("ignores the editorial fields", () => {
        fc.assert(fc.property(registeredAgreementArb, fc.string(), (doc, description) => {
            expect(agreementHashOf({ ...doc, description, name: `${doc.name ?? ""}!` })).toBe(agreementHashOf({ clauses: doc.clauses }));
        }));
    });

    it("moves with any clause value", () => {
        fc.assert(fc.property(registeredAgreementArb, (doc) => {
            const [first] = Object.keys(doc.clauses) as `0x${string}`[];
            const changed = { clauses: { ...doc.clauses, [first]: { ...doc.clauses[first], __moved: true } } };
            expect(agreementHashOf(changed)).not.toBe(agreementHashOf(doc));
        }));
    });
});

describe("the two-key provenance bytes", () => {
    it("decode back to the two keys they name", () => {
        fc.assert(fc.property(bytes32Arb, bytes32Arb, (agreementHash, processDesignHash) => {
            expect(decodeProvenanceContent(provenanceLeafBytes(agreementHash, processDesignHash)))
                .toEqual({ agreementHash, processDesignHash });
        }));
    });
});
