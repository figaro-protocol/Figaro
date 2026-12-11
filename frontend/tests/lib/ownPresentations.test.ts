/**
 * The holder's own credential presentations in the holder store
 * (`keepOwnPresentations`, `heldOwnPresentation`, `heldPresentationPresets`).
 *
 * Proves: an attachment is kept under the order's hash in the domain of the
 * contract it was made for, its clause and its stage, and read back for that
 * wallet and chain only; a value that is not a presentation is refused and
 * nothing is kept; the entry outlives the tab's copy of the sent order
 * (`forgetSentOrder`); the export carries it and an import into a clean
 * browser brings it back; the holder's removal takes it. The rail's offer is
 * made only for a field whose declared format is the presentation format, at
 * the place a presentation is kept, and names the request's standard.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeOrderHash, type Commitment, type Hex, type PresentationAttachment } from "@figaro-protocol/sdk";
import { PRESENTATION_FORMAT, encodePresentation, type FieldSpec } from "@figaro-protocol/sdk/clauses";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";

const CORE = "0x00000000000000000000000000000000000000c0" as Hex;
const VERIFIER = "0x00000000000000000000000000000000000000b7" as Hex;
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));

import {
    exportKeptWitnessContent,
    forgetHeldWitnessContent,
    heldOwnPresentation,
    importKeptWitnessContent,
    keepOwnPresentations,
} from "@/lib/core/witnessContent";
import { heldPresentationPresets } from "@/lib/checkout/presentationCheck";
import { forgetSentOrder, keepSentOrder } from "@/lib/checkout/signedUnsentOrders";

const BUYER = "0x2222222222222222222222222222222222222222";
const SELLER = "0x1111111111111111111111111111111111111111";
const CHAIN = 31337;
const HOLDER = { address: SELLER, chainId: CHAIN };
const CLAUSE = `0x${"c1".repeat(32)}` as Hex;
const STAGE = 1;
const FIELD = "presentation";
const STANDARD = "a-standard-no-verifier-reads";

const commitment: Commitment = {
    processId: `0x${"00".repeat(32)}` as Hex,
    buyer: BUYER,
    seller: SELLER,
    token: `0x${"44".repeat(20)}` as Hex,
    payment: 3n,
    runningTotal: 3n,
    checkoutHash: `0x${"ab".repeat(32)}` as Hex,
    salt: 1n,
    commitDeadline: 4_000_000_000n,
};
const presentation = encodePresentation({ standard: STANDARD, presentation: { challenge: "c", audience: "a" } });
const attachment: PresentationAttachment = { clause: CLAUSE, stage: STAGE, content: { [FIELD]: presentation } };
const direct = computeOrderHash(commitment, CHAIN, CORE);
const place = { orderHash: direct, clause: CLAUSE, stage: STAGE, field: FIELD };
const presentationField = { name: FIELD, type: "string", format: PRESENTATION_FORMAT } as FieldSpec;

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
});

describe("keepOwnPresentations", () => {
    it("keeps each attachment under the order's hash for the contract it was made for, and reads it back for that wallet only", () => {
        expect(keepOwnPresentations(HOLDER, { commitment, chainId: CHAIN, contract: CORE, attachments: [attachment] })).toBe("kept");
        expect(heldOwnPresentation(HOLDER, place)).toBe(presentation);
        // Another path's hash, another wallet, another chain: none.
        expect(heldOwnPresentation(HOLDER, { ...place, orderHash: computeOrderHash(commitment, CHAIN, VERIFIER) })).toBeNull();
        expect(heldOwnPresentation({ address: BUYER, chainId: CHAIN }, place)).toBeNull();
        expect(heldOwnPresentation({ address: SELLER, chainId: 1 }, place)).toBeNull();
        expect(heldOwnPresentation(HOLDER, { ...place, stage: 0 })).toBeNull();
    });

    it("keeps nothing without an attachment, and refuses a value that is not a presentation or a wallet that is not connected", () => {
        expect(keepOwnPresentations(HOLDER, { commitment, chainId: CHAIN, contract: CORE, attachments: null })).toBe("none");
        expect(keepOwnPresentations(HOLDER, { commitment, chainId: CHAIN, contract: CORE, attachments: [{ ...attachment, content: { [FIELD]: "not json" } }] })).toBe("refused");
        expect(keepOwnPresentations(null, { commitment, chainId: CHAIN, contract: CORE, attachments: [attachment] })).toBe("refused");
        expect(heldOwnPresentation(HOLDER, place)).toBeNull();
    });

    it("outlives the tab's copy of the sent order, which is forgotten once the order is committed", () => {
        const payload = { commitment, agreement: { version: "a1", buyer: BUYER, seller: SELLER, clauses: [] }, sellerSig: `0x${"5a".repeat(65)}`, presentations: [attachment] } as unknown as CommitmentPayload;
        keepOwnPresentations(HOLDER, { commitment, chainId: CHAIN, contract: CORE, attachments: [attachment] });
        const orderId = keepSentOrder({ ...HOLDER, payload });
        forgetSentOrder({ ...HOLDER, orderId });
        expect(heldOwnPresentation(HOLDER, place)).toBe(presentation);
    });

    it("rides the holder's export, comes back by import into a clean browser, and goes with the holder's removal", () => {
        keepOwnPresentations(HOLDER, { commitment, chainId: CHAIN, contract: CORE, attachments: [attachment] });
        const file = exportKeptWitnessContent(HOLDER);
        expect(file).not.toBeNull();
        expect(JSON.parse(file!).presentations).toEqual([{ orderHash: direct, clause: CLAUSE, stage: STAGE, content: { [FIELD]: presentation } }]);
        expect(forgetHeldWitnessContent(HOLDER)).toBe(1);
        expect(heldOwnPresentation(HOLDER, place)).toBeNull();
        expect(importKeptWitnessContent(HOLDER, file!)).toEqual({ kept: 1, dropped: 0, refusal: null });
        expect(heldOwnPresentation(HOLDER, place)).toBe(presentation);
    });
});

describe("heldPresentationPresets", () => {
    const at = { orderHash: direct, clauseKey: CLAUSE, stage: STAGE };

    it("offers the kept presentation for a field of the presentation format, naming the request's standard", () => {
        keepOwnPresentations(HOLDER, { commitment, chainId: CHAIN, contract: CORE, attachments: [attachment] });
        const presets = heldPresentationPresets(HOLDER, at, presentationField);
        expect(presets).toHaveLength(1);
        expect(presets[0]!.value).toBe(presentation);
        expect(presets[0]!.label).toContain(STANDARD);
    });

    it("offers nothing where none is kept, and nothing for a field of another format", () => {
        expect(heldPresentationPresets(HOLDER, at, presentationField)).toEqual([]);
        keepOwnPresentations(HOLDER, { commitment, chainId: CHAIN, contract: CORE, attachments: [attachment] });
        expect(heldPresentationPresets(HOLDER, at, { name: FIELD, type: "string" } as FieldSpec)).toEqual([]);
        expect(heldPresentationPresets(HOLDER, { ...at, stage: 2 }, presentationField)).toEqual([]);
    });
});
