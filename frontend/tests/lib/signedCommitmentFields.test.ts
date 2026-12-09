/**
 * The meaning table of the signed commitment's fields: one meaning for each
 * field of the typed data the wallet is asked to sign (`COMMITMENT_TYPES`),
 * and none for a field it lacks. The signing modal renders it
 * (`AgreementPreviewModalWalletFields.test.tsx`).
 */
import { describe, expect, it } from "vitest";
import { COMMITMENT_TYPES } from "@figaro-protocol/sdk";
import { SIGNED_FIELD_MEANING, signedFieldRows } from "@/lib/checkout/signedCommitmentFields";

describe("the meaning of each signed field", () => {
    it("has a meaning for each field of the typed data and none for a field it lacks", () => {
        expect(Object.keys(SIGNED_FIELD_MEANING).sort()).toEqual(COMMITMENT_TYPES.Commitment.map((f) => f.name).sort());
        expect(signedFieldRows().every((r) => r.meaning.length > 0)).toBe(true);
    });
});
