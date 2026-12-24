/**
 * CommitmentSharePanel — the holder's credential presentation, taken before a
 * signed order leaves and carried with it.
 *
 * Proves: where the signed agreement's presentation request names the buyer
 * as its holder, the buyer's share panel offers the attach panel; what the
 * buyer pastes rides the order the panel sends, and it verifies for that
 * order when the seller's side checks it (`checkAgreementPresentations` with
 * `holder: "buyer"`, the check `/sign` runs). Where the request names the
 * seller, the buyer is offered nothing. The panel is mounted by the request's
 * own `holder`, never by a clause's name. The buyer's own copy is kept in
 * the holder store for its attestation (`keepOwnPresentations`).
 *
 * Does not prove: the path read from the signature (stood in here as the
 * direct path), or the sealed send itself (the share is stood in and records
 * what it was handed).
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAIN_ID } from "../support/parties";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";

const { BUYER, SELLER, CORE } = vi.hoisted(() => ({
    BUYER: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const,
    SELLER: "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc" as const,
    CORE: "0x00000000000000000000000000000000000000c0" as const,
}));
const SELLER_KEY = generateOrderKeypair();

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => BUYER }, {
    useWalletClient: () => ({ data: null }),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: CORE }));
vi.mock("@/lib/data/runtimeServicesContext", () => ({
    useRuntimeServices: () => ({ handoffMessaging: {}, evidenceTransport: {} }),
}));
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async () => "ipfs://bafyprofile",
}));
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/profileFetcher")>()),
    fetchMemberProfile: async () => ({
        name: "Seller A1",
        handoffSealingKey: await (await import("../support/signedSealingKey")).signedKeyFor(SELLER, SELLER_KEY.publicKeyHex),
    }),
}));
vi.mock("qrcode", () => ({ toDataURL: async () => "data:image/png;base64," }));
// The path the order was signed for, read from its signature: the direct path.
vi.mock("@/lib/checkout/pathChoice", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/pathChoice")>()),
    usePayloadPath: () => ({ status: "present", value: "direct" }),
}));
const shareCalls: Array<{ payload: CommitmentPayload }> = [];
vi.mock("@/lib/checkout/orderSignedAndShared", () => ({
    shareSignedOrder: async (params: { payload: CommitmentPayload }) => {
        shareCalls.push(params);
        return "sent";
    },
}));
vi.mock("@/lib/checkout/signedUnsentOrders", () => ({ keepSentOrder: vi.fn() }));

import {
    checkAgreementPresentations,
    computeCheckoutHash,
    computeOrderHash,
    presentationChallenge,
    registerPresentationVerifier,
    type Agreement,
    type Commitment,
    type Hex,
} from "@figaro-protocol/sdk";
import { encodePresentationRequest, presentationFieldsOf, type PresentationRequestV1 } from "@figaro-protocol/sdk/clauses";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { CommitmentSharePanel } from "@/components/runtime/CommitmentSharePanel";
import { heldOwnPresentation } from "@/lib/core/witnessContent";

const STAND_IN = "frontend-test-stand-in-share";
registerPresentationVerifier(STAND_IN, async ({ presentation, challenge, audience }) => {
    const p = presentation.presentation as { challenge: string; audience: string; issuer: string };
    if (p.challenge !== challenge || p.audience !== audience) throw new Error("the presentation was made for another order");
    return { kind: "shown", issuer: p.issuer, disclosed: {} };
});

let clauseKey: Hex;

/** The buyer-signed order whose agreement carries one request held by `holder`. */
function orderHeldBy(holder: PresentationRequestV1["holder"]): CommitmentPayload {
    const request = presentationFieldsOf(specSource().get(clauseKey)!)!.request;
    const agreement: Agreement = {
        version: "a1", buyer: BUYER, seller: SELLER,
        clauses: [{ clause: clauseKey, data: { [request]: encodePresentationRequest({ holder, standard: STAND_IN, query: { q: 1 }, issuers: [] }) } }],
    };
    const commitment = {
        processId: `0x${"00".repeat(32)}`, buyer: BUYER, seller: SELLER, token: "0x00000000000000000000000000000000000000c1",
        payment: 25n, runningTotal: 25n, checkoutHash: computeCheckoutHash(agreement), salt: 7n, commitDeadline: 1_893_456_000n,
    } as Commitment;
    return { commitment, agreement, buyerSig: "0xabcdef" } as CommitmentPayload;
}

beforeAll(async () => {
    await primeClauseSpecs(["figaro-credential-proof"]);
    clauseKey = keyOf("figaro-credential-proof") as Hex;
});

beforeEach(() => {
    shareCalls.length = 0;
    localStorage.clear();
});

describe("CommitmentSharePanel — the buyer as the holder", () => {
    it("takes the buyer's presentation before the order leaves, and sends it with the order", async () => {
        const payload = orderHeldBy("buyer");
        render(<CommitmentSharePanel payload={payload} step="awaiting-seller" tokenDecimals={6} />);
        const { challenge, audience } = presentationChallenge(payload.commitment, CHAIN_ID, CORE);
        expect((await screen.findByTestId("share-own-presentations-challenge")).textContent).toBe(challenge);
        const pasted = JSON.stringify({ standard: STAND_IN, presentation: { challenge, audience, issuer: "issuer-b" } });
        await act(async () => {
            fireEvent.change(screen.getByTestId(`share-own-presentations-input-${clauseKey.toLowerCase()}`), { target: { value: pasted } });
        });
        await screen.findByTestId("commitment-sealing-sealed");
        await waitFor(() => expect(screen.getByTestId("send-commitment-sealed")).toBeEnabled());
        await act(async () => { fireEvent.click(screen.getByTestId("send-commitment-sealed")); });
        await waitFor(() => expect(shareCalls).toHaveLength(1));
        const sent = shareCalls[0]!.payload;
        expect(sent.presentations).toHaveLength(1);
        const outcomes = await checkAgreementPresentations({
            commitment: sent.commitment, agreement: sent.agreement!, specs: specSource(), chainId: CHAIN_ID, contract: CORE,
            attachments: sent.presentations, fetchJson: async () => null, holder: "buyer",
        });
        expect(outcomes.map((o) => o.outcome.kind)).toEqual(["verifies-against-request"]);
        // The buyer's own copy is kept for its attestation, under the order's
        // hash on the path it is signed for: exactly what was sent.
        const sentAttachment = sent.presentations![0]!;
        const [field, text] = Object.entries(sentAttachment.content)[0]!;
        expect(heldOwnPresentation({ address: BUYER, chainId: CHAIN_ID }, {
            orderHash: computeOrderHash(payload.commitment, CHAIN_ID, CORE), clause: sentAttachment.clause, stage: sentAttachment.stage, field,
        })).toBe(text);
    });

    it("offers the buyer nothing where the request names the seller", async () => {
        render(<CommitmentSharePanel payload={orderHeldBy("seller")} step="awaiting-seller" tokenDecimals={6} />);
        await screen.findByTestId("commitment-sealing-sealed");
        expect(screen.queryByTestId("share-own-presentations")).toBeNull();
    });
});
