/**
 * Shared fast-check arbitraries for the SDK property-based tests — generators
 * of VALID domain inputs (hex shapes, address forms, JSON-safe clause data,
 * unique clause keys) reused by the codec round-trip, checkout conservation,
 * and merkle inclusion properties. Complements (never replaces) the pinned
 * golden vectors and the EIP-712 parity hard gate.
 */
import fc from "fast-check";
import type { Agreement, AgreementClause } from "../src/agreement.js";
import type { ProcessDesign, RegisteredAgreement, ProcessDesignAgreement } from "../src/process.js";
import type { Commitment } from "../src/types.js";

/** Fixed-width lowercase hex string of `bytes` bytes (0x-prefixed). */
export function hexOf(bytes: number): fc.Arbitrary<`0x${string}`> {
    return fc
        .bigInt({ min: 0n, max: (1n << BigInt(bytes * 8)) - 1n })
        .map((v) => `0x${v.toString(16).padStart(bytes * 2, "0")}` as `0x${string}`);
}

export const addressArb = hexOf(20);
export const bytes32Arb = hexOf(32);
export const uint256Arb = fc.bigInt({ min: 0n, max: (1n << 256n) - 1n });

/** The keys the deserializer drops, so that no document reaches a prototype. */
export const PROTOTYPE_KEYS = ["__proto__", "constructor", "prototype"];

/** Object keys that survive the prototype-pollution stripping reviver (the
 *  deserializer DROPS `__proto__`/`constructor`/`prototype` by design, so a
 *  round-trip generator must never emit them). */
const safeKeyArb = fc
    .string({ minLength: 1, maxLength: 8 })
    .filter((k) => !PROTOTYPE_KEYS.includes(k));

/** JSON-safe scalar (no bigints — canonical agreement data carries none, and
 *  no -0/NaN/Infinity, which JSON cannot round-trip). */
const jsonLeafArb = fc.oneof(
    fc.string({ maxLength: 12 }),
    fc.integer(),
    fc.boolean(),
    fc.constant(null),
);

/** A clause's `data`: a JSON-safe record, one level of nesting. */
export const clauseDataArb: fc.Arbitrary<Record<string, unknown>> = fc.dictionary(
    safeKeyArb,
    fc.oneof(
        jsonLeafArb,
        fc.array(jsonLeafArb, { maxLength: 3 }),
        fc.dictionary(safeKeyArb, jsonLeafArb, { maxKeys: 3 }),
    ),
    { maxKeys: 4 },
);

export const clauseArb: fc.Arbitrary<AgreementClause> = fc.record({
    clause: fc.array(fc.integer({ min: 0, max: 255 }), { minLength: 32, maxLength: 32 }).map((b) => (`0x${b.map((x) => x.toString(16).padStart(2, "0")).join("")}`) as `0x${string}`),
    data: clauseDataArb,
});

/** A valid Agreement: unique clause keys (computeCheckoutHash rejects
 *  duplicates), any wallet as buyer/seller. */
export function agreementArb(minClauses: number): fc.Arbitrary<Agreement> {
    return fc.record({
        version: fc.constant("a1" as const),
        buyer: addressArb,
        seller: addressArb,
        clauses: fc.uniqueArray(clauseArb, {
            selector: (s) => s.clause,
            minLength: minClauses,
            maxLength: 6,
        }),
    });
}

/** A fully populated Commitment struct (the shape FigaroCore's EIP-712
 *  signature covers — every field a valid width). */
export const commitmentArb: fc.Arbitrary<Commitment> = fc.record({
    processId: bytes32Arb,
    buyer: addressArb,
    seller: addressArb,
    token: addressArb,
    payment: uint256Arb,
    runningTotal: uint256Arb,
    checkoutHash: bytes32Arb,
    salt: uint256Arb,
    commitDeadline: uint256Arb,
});

/** A registered agreement's composed document: unique clause keys, JSON-safe
 *  values, and optional editorial prose (outside the key). */
export const registeredAgreementArb: fc.Arbitrary<RegisteredAgreement> = fc.record({
    clauses: fc.uniqueArray(clauseArb, { selector: (s) => s.clause, minLength: 1, maxLength: 5 })
        .map((clauseEntries) => Object.fromEntries(clauseEntries.map((s) => [s.clause, s.data ?? {}])) as RegisteredAgreement["clauses"]),
    name: fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
    summary: fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
}).map(({ name, summary, clauses }) => ({
    ...(name !== undefined ? { name } : {}),
    ...(summary !== undefined ? { summary } : {}),
    clauses,
}));

/** A process design: one to six agreements, each binding a random
 *  agreement hash (a key may repeat across agreements), each agreement
 *  after the root naming earlier agreements as parents in its own `follows`
 *  (the entry's field the design hash covers, src/process.ts), with
 *  optional fills and optional process-design-scoped terms. */
export const processDesignArb: fc.Arbitrary<ProcessDesign> = fc.record({
    keys: fc.array(bytes32Arb, { minLength: 1, maxLength: 6 }),
    edges: fc.array(fc.array(fc.nat(), { maxLength: 2 }), { minLength: 6, maxLength: 6 }),
    fills: fc.array(fc.dictionary(bytes32Arb, clauseDataArb, { maxKeys: 2 }), { minLength: 6, maxLength: 6 }),
    terms: fc.option(fc.dictionary(bytes32Arb, clauseDataArb, { minKeys: 1, maxKeys: 2 }), { nil: undefined }),
}).map(({ keys, edges, fills, terms }) => {
    const agreements: ProcessDesignAgreement[] = keys.map((agreementHash, i) => {
        const follows = i === 0 ? [] : [...new Set(edges[i].map((n) => `agreement-${n % i}`))];
        return { id: `agreement-${i}`, agreementHash, clauses: fills[i] as ProcessDesignAgreement["clauses"], follows };
    });
    return { ...(terms ? { processDesignClauses: terms as ProcessDesign["processDesignClauses"] } : {}), agreements };
});
