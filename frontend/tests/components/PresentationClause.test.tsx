/**
 * A credential presentation in the reference frontend, in the phase that owns
 * each part:
 *
 *   - design: a field of the request format is filled from its parts, and its
 *     value is the request's canonical JSON (`PresentationRequestFieldInput`);
 *   - checkout, the holder: the page shows the order's challenge and takes a
 *     presentation its own wallet produced, and the SDK builds the attachment
 *     (`PresentationAttachPanel`);
 *   - checkout, the counterparty: the page shows each outcome of the SDK's
 *     check, with what a verifying presentation does not show, and gates
 *     nothing (`PresentationCheck`);
 *   - runtime: a field of the presentation format refuses text that is not a
 *     presentation, and says the chain carries only its fingerprint
 *     (`PresentationFieldInput`).
 *
 * The inputs are found by declared format (`getFieldFormatInput`), never by a
 * clause's or a field's name. The verifier is a stand-in registered by this
 * file alone, under a standard name no other file uses.
 */
import React from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { CHAIN_ID, CORE } from "../support/parties";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
    checkAgreementPresentations,
    computeCheckoutHash,
    presentationChallenge,
    registerPresentationVerifier,
    type Agreement,
    type Commitment,
    type Hex,
    type PresentationAttachment,
} from "@figaro-protocol/sdk";
import {
    encodePresentation,
    encodePresentationRequest,
    parsePresentationRequest,
    presentationFieldsOf,
    PRESENTATION_FORMAT,
    PRESENTATION_REQUEST_FORMAT,
    type PresentationRequestV1,
} from "@figaro-protocol/sdk/clauses";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";

// A wallet is connected: the attach panel keeps what it hands up for its holder.
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => ANVIL_ACCOUNTS[1] }));

import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { getFieldFormatInput } from "@/components/runtime/fieldFormatInputs";
import { PresentationCheck } from "@/components/runtime/PresentationCheck";
import { PresentationAttachPanel } from "@/components/runtime/PresentationAttachPanel";

const STAND_IN = "frontend-test-stand-in-presentation";
registerPresentationVerifier(STAND_IN, async ({ presentation, challenge, audience }) => {
    const p = presentation.presentation as { challenge: string; audience: string; issuer: string; claims: unknown; unreadable?: true };
    if (p.unreadable) return { kind: "unchecked", reason: "the issuer document could not be read" };
    if (p.challenge !== challenge) throw new Error("the presentation was made for another challenge");
    if (p.audience !== audience) throw new Error("the presentation was made for another audience");
    return { kind: "shown", issuer: p.issuer, disclosed: p.claims };
});

const BUYER = "0x0376AAc07Ad725E01357B1725B5ceC61aE10473c" as Hex;
const SELLER = "0xAd29D7a8aD3639F97798c768202F27C1dE81DC55" as Hex;
const REQUEST: PresentationRequestV1 = { holder: "seller", standard: STAND_IN, query: { claim: "licensed" }, issuers: ["issuer-a"] };

let clauseKey: Hex;
let requestField: string;
let payload: CommitmentPayload;

beforeAll(async () => {
    await primeClauseSpecs(["figaro-credential-proof"]);
    clauseKey = keyOf("figaro-credential-proof") as Hex;
    const fields = presentationFieldsOf(specSource().get(clauseKey)!);
    requestField = fields!.request;
    const agreement: Agreement = {
        version: "a1", buyer: BUYER, seller: SELLER,
        clauses: [{ clause: clauseKey, data: { [requestField]: encodePresentationRequest(REQUEST) } }],
    };
    const commitment: Commitment = {
        processId: `0x${"00".repeat(32)}`, buyer: BUYER, seller: SELLER, token: "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f",
        payment: 100n, runningTotal: 100n, checkoutHash: computeCheckoutHash(agreement), salt: 7n, commitDeadline: 2000n,
    };
    payload = { commitment, agreement };
});

/** The presentation the holder's own wallet would make for `payload`. */
function madeFor(p: CommitmentPayload, over: Record<string, unknown> = {}) {
    const { challenge, audience } = presentationChallenge(p.commitment, CHAIN_ID, CORE);
    return { standard: STAND_IN, presentation: { challenge, audience, issuer: "issuer-a", claims: { licensed: true }, ...over } };
}

/** The payload carrying one attachment for the request, of `presentation`. */
function carrying(presentation: object): CommitmentPayload {
    const fields = presentationFieldsOf(specSource().get(clauseKey)!)!;
    return {
        ...payload,
        presentations: [{ clause: clauseKey, stage: fields.stage, content: { [fields.presentation]: encodePresentation(presentation as never) } }],
    };
}

describe("design — a field of the request format", () => {
    it("the format maps to the request input, and the presentation format to the presentation input", () => {
        expect(getFieldFormatInput(PRESENTATION_REQUEST_FORMAT)).not.toBeNull();
        expect(getFieldFormatInput(PRESENTATION_FORMAT)).not.toBeNull();
        expect(getFieldFormatInput(PRESENTATION_REQUEST_FORMAT)).not.toBe(getFieldFormatInput(PRESENTATION_FORMAT));
    });

    it("fills the request from its parts as canonical JSON, and holds no value while a part breaks the format", () => {
        const Input = getFieldFormatInput(PRESENTATION_REQUEST_FORMAT)!;
        const onChange = vi.fn();
        render(<Input value="" onChange={onChange} testId="req" />);
        fireEvent.click(screen.getByTestId("req-holder-buyer"));
        fireEvent.change(screen.getByTestId("req-standard"), { target: { value: "some-standard" } });
        fireEvent.change(screen.getByTestId("req-query"), { target: { value: "{ not json" } });
        expect(onChange).toHaveBeenLastCalledWith(undefined);
        expect(screen.getByTestId("req-refused").textContent).toMatch(/\$\.query/);
        fireEvent.change(screen.getByTestId("req-query"), { target: { value: '{ "b": 1, "a": 2 }' } });
        fireEvent.change(screen.getByTestId("req-issuers"), { target: { value: "issuer-x\n\nissuer-y" } });
        const value = onChange.mock.calls.at(-1)![0] as string;
        const read = parsePresentationRequest(value);
        expect(read.ok && read.value).toEqual({ holder: "buyer", standard: "some-standard", query: { a: 2, b: 1 }, issuers: ["issuer-x", "issuer-y"] });
        expect(screen.queryByTestId("req-refused")).toBeNull();
    });
});

describe("checkout — the counterparty's check, shown before it signs", () => {
    const outcomeOf = async (p: CommitmentPayload) => {
        render(<PresentationCheck payload={p} contract={CORE} holder="seller" testId="check" />);
        const item = await screen.findByTestId("check-outcome");
        return item;
    };

    it("a presentation made for this order verifies against the request, with its issuer and what it does not show", async () => {
        const item = await outcomeOf(carrying(madeFor(payload)));
        expect(item.getAttribute("data-kind")).toBe("verifies-against-request");
        expect(screen.getByTestId("presentation-issuer").textContent).toBe("issuer-a");
        const limits = screen.getByTestId("check-limits").textContent ?? "";
        expect(limits).toMatch(/subject is the holder of the wallet/);
        expect(limits).toMatch(/issuer checked the facts/);
        expect(limits).toMatch(/gates nothing/);
        expect(item.textContent).not.toMatch(/\bverified\b/i);
    });

    it("a presentation made for another order does not verify, with the verifier's reason", async () => {
        const other = { ...payload, commitment: { ...payload.commitment, salt: 8n } };
        const item = await outcomeOf(carrying(madeFor(other)));
        expect(item.getAttribute("data-kind")).toBe("does-not-verify");
        expect(item.textContent).toMatch(/made for another challenge/);
    });

    it("no presentation attached is unchecked, with what was not checked", async () => {
        const none = await outcomeOf(payload);
        expect(none.getAttribute("data-kind")).toBe("unchecked");
        expect(none.textContent).toMatch(/no presentation is attached/);
    });

    it("a standard this page registered no verifier for is unchecked, never a pass", async () => {
        const unknown = "a-standard-nobody-registered";
        const agreement: Agreement = {
            ...payload.agreement!,
            clauses: [{ clause: clauseKey, data: { [requestField]: encodePresentationRequest({ ...REQUEST, standard: unknown }) } }],
        };
        const p = { commitment: { ...payload.commitment, checkoutHash: computeCheckoutHash(agreement) }, agreement };
        const item = await outcomeOf({ ...carrying({ ...madeFor(p), standard: unknown }), ...p });
        expect(item.getAttribute("data-kind")).toBe("unchecked");
        expect(item.textContent).toMatch(/no verifier/);
    });

    it("renders nothing when the agreement carries no request the other party presents", () => {
        const { container } = render(<PresentationCheck payload={payload} contract={CORE} holder="buyer" testId="check" />);
        expect(container.innerHTML).toBe("");
    });
});

describe("checkout — the holder attaches what its own wallet produced", () => {
    it("shows the order's challenge, takes a pasted presentation, and the attachment it hands up verifies for this order", async () => {
        let attached: PresentationAttachment[] | null = null;
        render(
            <PresentationAttachPanel payload={payload} chainId={CHAIN_ID} contract={CORE} role="seller" onAttachments={(a) => { attached = a; }} testId="own" />,
        );
        const { challenge, audience } = presentationChallenge(payload.commitment, CHAIN_ID, CORE);
        expect(screen.getByTestId("own-challenge").textContent).toBe(challenge);
        expect(screen.getByTestId("own-audience").textContent).toBe(audience);
        // The wallet's output, with its keys in any order and spaced.
        const pasted = JSON.stringify(madeFor(payload), null, 2);
        await act(async () => {
            fireEvent.change(screen.getByTestId(`own-input-${clauseKey.toLowerCase()}`), { target: { value: pasted } });
        });
        await waitFor(() => expect(attached).not.toBeNull());
        const outcomes = await checkAgreementPresentations({
            commitment: payload.commitment, agreement: payload.agreement!, specs: specSource(), chainId: CHAIN_ID, contract: CORE,
            attachments: attached!, fetchJson: async () => null, holder: "seller",
        });
        expect(outcomes.map((o) => o.outcome.kind)).toEqual(["verifies-against-request"]);
    });
});

describe("runtime — a field of the presentation format", () => {
    it("refuses text that is not a presentation, and on a private field says the chain carries only its fingerprint", () => {
        const Input = getFieldFormatInput(PRESENTATION_FORMAT)!;
        const onChange = vi.fn();
        render(<Input value="" onChange={onChange} testId="pres" disposition="private" />);
        fireEvent.change(screen.getByTestId("pres"), { target: { value: '{"standard":""}' } });
        expect(onChange).toHaveBeenLastCalledWith(undefined);
        expect(screen.getByTestId("pres-refused").textContent).toMatch(/standard/);
        expect(screen.getByTestId("pres-private").textContent).toMatch(/only its fingerprint/);
    });
});
