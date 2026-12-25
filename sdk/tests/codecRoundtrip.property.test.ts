/**
 * Property-based codec round-trips (fast-check) — for arbitrary VALID inputs,
 * decode(encode(x)) is deep-equal to x and re-encoding is byte-stable.
 *
 * Covers the SDK's two encode/decode pairs:
 *   - `serializeCommitmentPayload` / `deserializeCommitmentPayload` (the agent
 *     offer envelope; bigints → hex strings → bigints)
 *   - `serializeProcessDesign` (canonical JSON) / `JSON.parse` — the pinned
 *     process design document's reader path, whose integrity check is recomputing
 *     `processDesignHashOf` from the parsed document.
 *
 * Complements (never replaces) the pinned golden vectors in
 * `commitmentPayload.test.ts` and the EIP-712 parity hard gate.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
    deserializeCommitmentPayload,
    serializeCommitmentPayload,
    type CommitmentPayload,
} from "../src/agent/coordination.js";
import { serializeProcessDesign } from "../src/projection.js";
import { processDesignHashOf, type ProcessDesign } from "../src/process.js";
import {
    addressArb,
    agreementArb,
    commitmentArb,
    hexOf,
    processDesignArb,
    uint256Arb,
} from "./propertyArbs.js";
import { keyOf } from "./specFixtures.js";

// ── Arbitraries ─────────────────────────────────────────────────────────────

const fundingLegArb = fc.record({
    enabled: fc.boolean(),
    inputToken: addressArb,
    maxInput: uint256Arb,
    permitNonce: uint256Arb,
    permitDeadline: uint256Arb,
    permitSignature: hexOf(65),
    swapData: hexOf(16),
});

const quoteRequestArb = fc.record({
    pricedFields: fc.array(
        fc.record({
            clause: hexOf(32),
            path: fc.string({ minLength: 1, maxLength: 24 }),
        }),
        { maxLength: 3 },
    ),
});

/** A valid offer envelope at any signing stage: signatures/funding/quote
 *  terms present or absent, agreement data JSON-safe (no bigints). */
const payloadArb: fc.Arbitrary<CommitmentPayload> = fc.record(
    {
        commitment: commitmentArb,
        agreement: agreementArb(0),
        buyerSig: hexOf(65),
        sellerSig: hexOf(65),
        buyerFunding: fundingLegArb,
        quoteRequest: quoteRequestArb,
    },
    { requiredKeys: ["commitment", "agreement"] },
);

// ── Properties ──────────────────────────────────────────────────────────────

describe("CommitmentPayload codec — property round-trip", () => {
    it("deserialize(serialize(p)) deep-equals p, with bigints revived", () => {
        fc.assert(
            fc.property(payloadArb, (payload) => {
                const decoded = deserializeCommitmentPayload(serializeCommitmentPayload(payload));
                expect(decoded).toEqual(payload);
                expect(typeof decoded.commitment.payment).toBe("bigint");
                expect(typeof decoded.commitment.salt).toBe("bigint");
                // A payload that carries buyer funding gets its maxInput back as a bigint.
                expect(typeof decoded.buyerFunding?.maxInput).toBe(payload.buyerFunding ? "bigint" : "undefined");
            }),
        );
    });

    it("re-serialization is byte-stable (serialize ∘ deserialize ∘ serialize = serialize)", () => {
        fc.assert(
            fc.property(payloadArb, (payload) => {
                const wire = serializeCommitmentPayload(payload);
                expect(serializeCommitmentPayload(deserializeCommitmentPayload(wire))).toBe(wire);
            }),
        );
    });
});

describe("Process design document — property round-trip", () => {
    it("JSON.parse(serialize(t).json) deep-equals t, and the reader's recomputed processDesignHash matches", () => {
        fc.assert(
            fc.property(processDesignArb, (processDesign) => {
                const { json, processDesignHash } = serializeProcessDesign(processDesign);
                const parsed = JSON.parse(json) as ProcessDesign;
                expect(parsed).toEqual(processDesign);
                // Reader-side integrity check: recompute from the fetched doc.
                expect(processDesignHashOf(parsed)).toBe(processDesignHash);
            }),
        );
    });

    it("identity is composition-derived: editorial prose never forks the hash; the composition always does", () => {
        fc.assert(
            fc.property(processDesignArb, fc.string({ maxLength: 16 }), (processDesign, prose) => {
                const { processDesignHash } = serializeProcessDesign(processDesign);
                // Renaming never forks the slug…
                const renamed = { ...processDesign, name: prose, description: prose };
                expect(serializeProcessDesign(renamed).processDesignHash).toBe(processDesignHash);
                // …but touching the composition always does.
                const grown: ProcessDesign = {
                    ...processDesign,
                    agreements: processDesign.agreements.map((a, i) =>
                        i === 0
                            ? { ...a, clauses: { ...a.clauses, [keyOf("figaro-consent")]: { doc: prose } } }
                            : a,
                    ),
                };
                expect(serializeProcessDesign(grown).processDesignHash).not.toBe(processDesignHash);
                // …and so does an edge: the last entry follows agreement-0, or
                // stops following it.
                const last = processDesign.agreements.length - 1;
                const reEdged: ProcessDesign = {
                    ...processDesign,
                    agreements: processDesign.agreements.map((a, i) => {
                        if (i !== last) return a;
                        const follows = a.follows ?? [];
                        return { ...a, follows: follows.includes("agreement-0") ? follows.filter((f) => f !== "agreement-0") : [...follows, "agreement-0"] };
                    }),
                };
                expect(serializeProcessDesign(reEdged).processDesignHash).not.toBe(processDesignHash);
            }),
        );
    });
});
