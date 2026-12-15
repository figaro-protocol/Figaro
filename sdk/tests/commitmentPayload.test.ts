/**
 * CommitmentPayload envelope — byte-exactness against the promotion golden
 * vectors (recorded from the live frontend implementation before the
 * unification; see frontend/tests/lib/promotionGoldenVectors.test.ts), plus
 * the prototype-pollution stripping the deserializer carries.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    MAX_COMMITMENT_PAYLOAD_BYTES,
    deserializeCommitmentPayload,
    serializeCommitmentPayload,
    type CommitmentPayload,
} from "../src/agent/coordination.js";
import { encodePresentation, encodePresentationRequest } from "../src/clauses/index.js";
import { keyOf, rawSpecOf } from "./specFixtures.js";

const vectors = JSON.parse(
    readFileSync(path.resolve(__dirname, "fixtures/promotion-golden-vectors.json"), "utf8"),
) as { commitmentPayload: { serialized: string } };

describe("CommitmentPayload — golden-vector byte-exactness", () => {
    it("deserialize → serialize reproduces the frozen envelope byte-for-byte", () => {
        const frozen = vectors.commitmentPayload.serialized;
        const payload = deserializeCommitmentPayload(frozen);
        // The frozen envelope came from the pre-unification frontend serializer.
        expect(serializeCommitmentPayload(payload)).toBe(frozen);
        // The commitment's numeric fields revive as bigints.
        expect(typeof payload.commitment.payment).toBe("bigint");
        expect(typeof payload.commitment.salt).toBe("bigint");
        expect(typeof payload.commitment.commitDeadline).toBe("bigint");
        expect(typeof payload.commitment.runningTotal).toBe("bigint");
    });

    it("deserialize strips prototype-pollution keys from a malicious envelope", () => {
        const malicious = vectors.commitmentPayload.serialized.replace(
            '"buyerSig"',
            '"__proto__":{"polluted":true},"buyerSig"',
        );
        const parsed = deserializeCommitmentPayload(malicious);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(parsed, "__proto__")).toBe(false);
    });
});

describe("CommitmentPayload — the presentations a party carries beside the commitment", () => {
    const KEY = keyOf("figaro-credential-proof");
    const spec = rawSpecOf("figaro-credential-proof") as {
        fields: { name: string; maxLength: number }[];
        stages: Record<string, { name: string; maxLength?: number }[]>;
    };
    const requestMax = spec.fields.find((f) => f.name === "presentationRequest")!.maxLength;
    const presentationMax = spec.stages["1"]!.find((f) => f.name === "presentation")!.maxLength!;
    /** A canonical value of the format at exactly `length` UTF-16 units, every
     *  free unit a character of three UTF-8 bytes: the most bytes a value
     *  under the spec's `maxLength` puts in the serialized envelope. */
    const widest = (length: number, make: (filler: string) => string): string => {
        const overhead = make("").length;
        const value = make("\u8a9e".repeat(length - overhead));
        expect(value.length).toBe(length);
        return value;
    };

    it("round-trips through serialize and deserialize, attachment by attachment", () => {
        const frozen = deserializeCommitmentPayload(vectors.commitmentPayload.serialized);
        const presentation = encodePresentation({ standard: "s", presentation: "p" });
        const payload: CommitmentPayload = { ...frozen, presentations: [{ clause: KEY, stage: 1, content: { presentation } }] };
        const back = deserializeCommitmentPayload(serializeCommitmentPayload(payload));
        expect(back.presentations).toEqual([{ clause: KEY, stage: 1, content: { presentation } }]);
        expect(back.commitment).toEqual(frozen.commitment);
    });

    it("the envelope cap holds for a request and a presentation at their spec's maxLength, of the widest characters", () => {
        const frozen = deserializeCommitmentPayload(vectors.commitmentPayload.serialized);
        const request = widest(requestMax, (filler) => encodePresentationRequest({ holder: "seller", standard: "s", query: filler, issuers: [] }));
        const presentation = widest(presentationMax, (filler) => encodePresentation({ standard: "s", presentation: filler }));
        const payload: CommitmentPayload = {
            ...frozen,
            agreement: { ...frozen.agreement, clauses: [...frozen.agreement.clauses, { clause: KEY, data: { presentationRequest: request } }] },
            presentations: [{ clause: KEY, stage: 1, content: { presentation, blinding: `0x${"11".repeat(32)}` } }],
        };
        const bytes = new TextEncoder().encode(serializeCommitmentPayload(payload)).length;
        expect(bytes).toBeLessThanOrEqual(MAX_COMMITMENT_PAYLOAD_BYTES);
    });
});

describe("deserializeCommitmentPayload — the edges of each check", () => {
    it("revives only a numeric field written as 0x hex, and leaves a number, a decimal text and an absent field as they are", () => {
        const payload = deserializeCommitmentPayload(JSON.stringify({
            commitment: { payment: "0x64", salt: 7, commitDeadline: "12" },
            buyerFunding: { maxInput: "0x5", permitNonce: 7, permitDeadline: "12" },
        })) as unknown as { commitment: Record<string, unknown>; buyerFunding: Record<string, unknown> };
        expect(payload.commitment).toEqual({ payment: 100n, salt: 7, commitDeadline: "12" });
        expect("runningTotal" in payload.commitment).toBe(false);
        expect(payload.buyerFunding).toEqual({ maxInput: 5n, permitNonce: 7, permitDeadline: "12" });
        const absent = deserializeCommitmentPayload(JSON.stringify({ commitment: {}, buyerFunding: {} })) as unknown as { commitment: object; buyerFunding: object };
        expect(absent).toEqual({ commitment: {}, buyerFunding: {} });
    });
});
