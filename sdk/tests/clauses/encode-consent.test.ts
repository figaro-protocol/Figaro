import { describe, expect, it } from "vitest";
import { decodeAbiParameters, type Hex } from "viem";
import { encodeContentFromSpec } from "../../src/clauses/encode.js";
import { validateContent } from "../../src/clauses/validate.js";
import { parsedSpec } from "../specFixtures.js";
import consentSpecRaw from "../../../clauses/figaro-consent.json" with { type: "json" };

// Test-local shape for the consent fixture (the encoder itself is generic and
// takes `Record<string, unknown>` — it knows nothing about consent).
interface ConsentContent {
    documents: readonly {
        documentHash: Hex; documentVersion: string; documentTitle: string;
        /** Optional locator for the affixed document; absent encodes as "". */
        documentUri?: string;
    }[];
}

const SAMPLE_HASH: Hex = `0x${"ab".repeat(32)}`;
const ALT_HASH: Hex = `0x${"cd".repeat(32)}`;

const PRIVACY_POLICY = { documentHash: SAMPLE_HASH, documentVersion: "1.0.0", documentTitle: "Privacy Policy" };
const ONE_DOCUMENT: ConsentContent = { documents: [PRIVACY_POLICY] };
const TWO_DOCUMENTS: ConsentContent = {
    documents: [
        { documentHash: SAMPLE_HASH, documentVersion: "1.0.0", documentTitle: "Terms of Service" },
        { documentHash: ALT_HASH, documentVersion: "2025-04-29", documentTitle: "Privacy Policy" },
    ],
};

const CONSENT_SPEC = parsedSpec(consentSpecRaw);
function encodeConsent(content: ConsentContent): Hex {
    return encodeContentFromSpec(CONSENT_SPEC, content as unknown as Record<string, unknown>);
}

/**
 * Post-Keystone consent encodes as `documents: tuple[]` per the
 * canonical object-array rule (struct-of-arrays was the pre-Keystone
 * per-clause shape). Each document tuple is
 * `(bytes32 documentHash, string documentVersion, string documentTitle,
 * string documentUri)` — the optional locator encodes "" when absent.
 */
function decodeConsent(
    bytes: Hex,
): readonly [readonly { documentHash: Hex; documentVersion: string; documentTitle: string; documentUri: string }[]] {
    return decodeAbiParameters(
        [
            {
                type: "tuple[]",
                components: [
                    { type: "bytes32", name: "documentHash" },
                    { type: "string", name: "documentVersion" },
                    { type: "string", name: "documentTitle" },
                    { type: "string", name: "documentUri" },
                ],
            },
        ],
        bytes,
    ) as readonly [readonly { documentHash: Hex; documentVersion: string; documentTitle: string; documentUri: string }[]];
}

describe("figaro-consent — spec", () => {
    it("accepts a single-document payload", () => {
        expect(validateContent(ONE_DOCUMENT, CONSENT_SPEC).ok).toBe(true);
    });

    it("accepts a multi-document payload", () => {
        expect(validateContent(TWO_DOCUMENTS, CONSENT_SPEC).ok).toBe(true);
    });

    it("rejects empty documents array (minItems 1)", () => {
        expect(validateContent({ documents: [] }, CONSENT_SPEC).ok).toBe(false);
    });

    it("rejects missing documents (required)", () => {
        expect(validateContent({}, CONSENT_SPEC).ok).toBe(false);
    });

    it("rejects non-bytes32 documentHash", () => {
        const content = {
            documents: [{ ...PRIVACY_POLICY, documentHash: "0xdeadbeef" }],
        };
        expect(validateContent(content, CONSENT_SPEC).ok).toBe(false);
    });

    it("rejects empty documentVersion (minLength 1)", () => {
        const content = {
            documents: [{ ...PRIVACY_POLICY, documentVersion: "" }],
        };
        expect(validateContent(content, CONSENT_SPEC).ok).toBe(false);
    });

    it("rejects documentVersion longer than 32 chars", () => {
        const content = {
            documents: [{ ...PRIVACY_POLICY, documentVersion: "a".repeat(33) }],
        };
        expect(validateContent(content, CONSENT_SPEC).ok).toBe(false);
    });

    it("rejects documentTitle longer than 200 chars", () => {
        const content = {
            documents: [{ ...PRIVACY_POLICY, documentTitle: "a".repeat(201) }],
        };
        expect(validateContent(content, CONSENT_SPEC).ok).toBe(false);
    });
});

describe("figaro-consent — encode/decode round-trip", () => {
    it("encodes and decodes a single document exactly", () => {
        const [docs] = decodeConsent(encodeConsent(ONE_DOCUMENT));
        expect(docs.length).toBe(1);
        expect(docs[0].documentHash.toLowerCase()).toBe(SAMPLE_HASH.toLowerCase());
        expect(docs[0].documentVersion).toBe("1.0.0");
        expect(docs[0].documentTitle).toBe("Privacy Policy");
        expect(docs[0].documentUri).toBe(""); // absent optional locator → ABI zero-value
    });

    it("round-trips the affixed document locator", () => {
        const content: ConsentContent = {
            documents: [
                {
                    documentHash: SAMPLE_HASH,
                    documentVersion: "1.0.0",
                    documentTitle: "Terms of Service",
                    documentUri: "ipfs://bafyexampledocumentcid",
                },
            ],
        };
        const [docs] = decodeConsent(encodeConsent(content));
        expect(docs[0].documentUri).toBe("ipfs://bafyexampledocumentcid");
    });

    it("encodes and decodes multiple documents exactly", () => {
        const [docs] = decodeConsent(encodeConsent(TWO_DOCUMENTS));
        expect(docs.length).toBe(2);
        expect(docs[1].documentVersion).toBe("2025-04-29");
        expect(docs[0].documentTitle).toBe("Terms of Service");
    });

    it("preserves a Unicode title through round-trip", () => {
        const content: ConsentContent = {
            documents: [
                { documentHash: SAMPLE_HASH, documentVersion: "2025-04-29", documentTitle: "プライバシーポリシー" },
            ],
        };
        const [docs] = decodeConsent(encodeConsent(content));
        expect(docs[0].documentTitle).toBe("プライバシーポリシー");
    });

    it("encodes the same content whatever order its keys were written in", () => {
        const reordered: ConsentContent = {
            documents: [
                { documentTitle: "Privacy Policy", documentVersion: "1.0.0", documentHash: SAMPLE_HASH },
            ],
        };
        expect(encodeConsent(reordered)).toBe(encodeConsent(ONE_DOCUMENT));
        expect(encodeConsent({ documents: [{ ...PRIVACY_POLICY, documentVersion: "1.0.1" }] })).not.toBe(encodeConsent(ONE_DOCUMENT));
    });
});
