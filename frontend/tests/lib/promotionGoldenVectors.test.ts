/**
 * The frozen bytes of three hash and serialization surfaces, reproduced
 * through the SDK build this frontend imports and the frontend's own spec
 * source (`specSource()` over the repository's clause specs):
 *
 *   1. the `CommitmentPayload` envelope (bigint to hex, and the keys a
 *      deserialize strips),
 *   2. an agreement's projection to its `checkoutHash` (a spec's default
 *      written in, the empty process log, the clause order),
 *   3. a process design's composition to its `processDesignHash`.
 *
 * The fixture is `sdk/tests/fixtures/promotion-golden-vectors.json`, and
 * the SDK's own tests read the same file (`sdk/tests/commitmentPayload.test.ts`,
 * `projection.test.ts`). This file is its one producer:
 * `HARVEST_GOLDEN_VECTORS=1` records it. A run without that flag asserts
 * the fixture and never rewrites it; recording over a mismatch hides it.
 *
 * Proves: the frontend's SDK build and its spec source give the bytes the
 * SDK's source gives. Does not prove anything the SDK's tests do not, for
 * the surfaces that read no spec.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Agreement, Commitment } from "@figaro-protocol/sdk";
import {
    deserializeCommitmentPayload,
    serializeCommitmentPayload,
    type CommitmentPayload,
} from "@figaro-protocol/sdk/agent";
import { canonicalize, buildOrderAgreement, buildProcessDesign, serializeProcessDesign } from "@figaro-protocol/sdk";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { primeClauseSpecs, resolveAuthored } from "./primeClauseSpecs";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

/** A clause map authored by NAME, resolved to clause keys over `clauses/` —
 *  the seeding's resolution (`resolveAuthoredClauseKeys`); the inputs below
 *  stay legible while every hashed byte carries keys. */
const byKey = (authored: Record<string, Record<string, unknown>>): Record<`0x${string}`, Record<string, unknown>> =>
    resolveAuthored({ agreements: [], processDesignClauses: authored }).processDesignClauses as Record<`0x${string}`, Record<string, unknown>>;

const HARVEST = process.env.HARVEST_GOLDEN_VECTORS === "1";
// Vitest cwd = frontend/; the fixture is shared with sdk/tests.
const FIXTURE_PATH = path.resolve(
    process.cwd(),
    "../sdk/tests/fixtures/promotion-golden-vectors.json",
);

// ── Fixed inputs (never change these once harvested) ────────────────────────

const BUYER = ANVIL_ACCOUNTS[0];
const SELLER = ANVIL_ACCOUNTS[16];

// Deterministic secp256k1 private keys (test-only, well below the curve order).
// A base64url plaintext of the shape the handoff wraps (an AES key).

function commerceData() {
    return {
        lineItems: [{ itemId: "item-1", name: "Test item", quantity: 1, unitPrice: "1" }],
    };
}

/** The projection cases the fixture freezes: a buyer-filled process-design-scoped
 *  clause carried in an order's agreement (applicable-law, the forum the buyer
 *  chose at checkout), and the process-log empty-anchor skip (merchant-process). */
function projectionCases() {
    return {
        defaults: buildOrderAgreement(BUYER, SELLER, byKey({
            "figaro-commerce": commerceData(),
            "figaro-applicable-law": { applicableLaw: "US-NY", forum: "us-federal-court" },
        }), specSource()),
        processLog: buildOrderAgreement(BUYER, SELLER, byKey({
            "figaro-commerce": commerceData(),
            "figaro-merchant-process": {},
        }), specSource()),
    };
}

/** Two-node parent-edged design (root + child), each order composing the
 *  commerce clause, exercising the local relabeling, the sparse-version
 *  normalization, and the placement of a clause that binds the whole process
 *  design (applicable-law declares design.scope "process-design" and no design fill —
 *  the designer composes it once for the whole process design with no values,
 *  and the buyer fills it at checkout). */
function processDesignCase() {
    const orders = [
        { orderHash: "synthetic-root", follows: [] },
        { orderHash: "synthetic-child", follows: ["synthetic-root"] },
    ];
    const built = buildProcessDesign({
        name: "Golden Vector Chain",
        orders,
        clausesByOrderId: { "synthetic-root": byKey({ "figaro-commerce": {} }), "synthetic-child": byKey({ "figaro-commerce": {} }) },
        processDesignClauses: byKey({ "figaro-applicable-law": {} }),
        specs: specSource(),
    });
    return {
        ...serializeProcessDesign(built.processDesign),
        // The agreements newly composed for the agreements, each as the
        // canonical document publish pins.
        agreements: Object.fromEntries(
            Object.entries(built.agreements).map(([key, doc]) => [key, canonicalize(doc)]),
        ),
    };
}

function payloadCase(agreement: Agreement, checkoutHash: `0x${string}`): CommitmentPayload {
    const commitment: Commitment = {
        processId: `0x${"00".repeat(32)}`,
        buyer: BUYER,
        seller: SELLER,
        token: "0x0000000000000000000000000000000000000001",
        payment: 25_000000000000000000n,
        runningTotal: 25_000000000000000000n,
        checkoutHash,
        salt: 0x1234n,
        commitDeadline: 1770000000n,
    };
    return { commitment, agreement, buyerSig: `0x${"ab".repeat(65)}` };
}

interface GoldenVectors {
    commitmentPayload: { serialized: string };
    agreementProjection: {
        defaults: { canonicalAgreement: string; checkoutHash: string };
        processLog: { canonicalAgreement: string; checkoutHash: string };
    };
    processDesign: { canonicalJson: string; processDesignHash: string; agreements: Record<string, string> };
}

beforeAll(async () => {
    await primeClauseSpecs([
        "figaro-commerce",
        "figaro-applicable-law",
        "figaro-merchant-process",
    ]);

    if (HARVEST) {
        const { defaults, processLog } = projectionCases();
        const processDesign = processDesignCase();
        const vectors: GoldenVectors = {
            commitmentPayload: {
                serialized: serializeCommitmentPayload(
                    payloadCase(defaults.agreement, defaults.checkoutHash),
                ),
            },
            agreementProjection: {
                defaults: {
                    canonicalAgreement: canonicalize(defaults.agreement),
                    checkoutHash: defaults.checkoutHash,
                },
                processLog: {
                    canonicalAgreement: canonicalize(processLog.agreement),
                    checkoutHash: processLog.checkoutHash,
                },
            },
            processDesign: {
                canonicalJson: processDesign.json,
                processDesignHash: processDesign.processDesignHash,
                agreements: processDesign.agreements,
            },
        };
        mkdirSync(path.dirname(FIXTURE_PATH), { recursive: true });
        writeFileSync(FIXTURE_PATH, `${JSON.stringify(vectors, null, 2)}\n`);
    }
});

function loadVectors(): GoldenVectors {
    expect(
        existsSync(FIXTURE_PATH),
        "fixture missing — record it once with HARVEST_GOLDEN_VECTORS=1",
    ).toBe(true);
    return JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as GoldenVectors;
}

describe("SDK-promotion golden vectors — the live bytes, frozen", () => {
    it("CommitmentPayload: serialization reproduces the frozen envelope and round-trips", () => {
        const v = loadVectors();
        const { defaults } = projectionCases();
        const payload = payloadCase(defaults.agreement, defaults.checkoutHash);
        expect(serializeCommitmentPayload(payload)).toBe(v.commitmentPayload.serialized);
        expect(deserializeCommitmentPayload(v.commitmentPayload.serialized)).toEqual(payload);
    });

    it("CommitmentPayload: deserialize strips prototype-pollution keys", () => {
        const v = loadVectors();
        const malicious = v.commitmentPayload.serialized.replace(
            '"buyerSig"',
            '"__proto__":{"polluted":true},"buyerSig"',
        );
        const parsed = deserializeCommitmentPayload(malicious);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(parsed, "__proto__")).toBe(false);
    });

    it("agreement projection: spec-default injection reproduces the frozen agreement + hash", () => {
        const v = loadVectors().agreementProjection.defaults;
        const { agreement, checkoutHash } = projectionCases().defaults;
        expect(canonicalize(agreement)).toBe(v.canonicalAgreement);
        expect(checkoutHash).toBe(v.checkoutHash);
    });

    it("agreement projection: the process-log empty anchor reproduces the frozen agreement + hash", () => {
        const v = loadVectors().agreementProjection.processLog;
        const { agreement, checkoutHash } = projectionCases().processLog;
        expect(canonicalize(agreement)).toBe(v.canonicalAgreement);
        expect(checkoutHash).toBe(v.checkoutHash);
    });

    it("process design: the composed clauses + relabeling reproduce the frozen process design, its agreements + processDesignHash", () => {
        const v = loadVectors().processDesign;
        const processDesign = processDesignCase();
        expect(processDesign.json).toBe(v.canonicalJson);
        expect(processDesign.processDesignHash).toBe(v.processDesignHash);
        expect(processDesign.agreements).toEqual(v.agreements);
    });
});
