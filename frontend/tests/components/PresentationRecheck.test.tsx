/**
 * A credential presentation checked again on the audit page, once its order
 * is committed, and the holder's presentation carried with the order it
 * sends.
 *
 * Proves:
 *   - the order's signed commitment and contract are read from its committed
 *     row on its own path, and a row whose path was not read, or whose fields
 *     do not hash to its order hash, gives a reason in their place
 *     (`signedOrderOnPath`);
 *   - the presentations the reader holds are read from the copies the
 *     attester's browser keeps, checked against each attestation's
 *     fingerprint: the producer `keepPrivateWitnessContent` and the consumer
 *     `heldWitnessReader` meet here (`heldPresentationAttachments`);
 *   - the check run again gives each of the three outcomes for every request,
 *     whoever holds it: verifies for a presentation made for this order, does
 *     not verify for one made for another order, unchecked where the reader
 *     holds none, and unchecked where the path was not read
 *     (`recheckOrderPresentations`);
 *   - the audit's card shows the outcome and the time the check used, and a
 *     viewer with no held copy sees it unchecked (`PresentationRecheck`);
 *   - the holder's attachments replace those the payload carried for the same
 *     clause and stage (`withPresentations`).
 *
 * Does not prove: that the audit page mounts the card for a real process (the
 * devnet spec `credential-presentation.devnet.spec.ts`), or any verifier of a
 * real standard. The verifier is a stand-in registered by this file alone,
 * under a standard name no other file uses, so no issuer document is read.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAIN_ID } from "../support/parties";
import { render, screen, waitFor } from "@testing-library/react";
import { keccak256 } from "viem";

const { CORE, VERIFIER, WALLET } = vi.hoisted(() => ({
    CORE: "0x00000000000000000000000000000000000c0e01" as const,
    VERIFIER: "0x00000000000000000000000000000000000bb001" as const,
    WALLET: "0xAd29D7a8aD3639F97798c768202F27C1dE81DC55" as const,
}));

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: { core: CORE, batchVerifier: VERIFIER },
        batchVerifier: () => VERIFIER,
    }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({
    client: () => ({ getBlock: async () => ({ timestamp: 1_900_000_100n }) }),
}));

import {
    computeCheckoutHash,
    computeCommitmentProcessId,
    computeOrderHash,
    OrderState,
    presentationChallenge,
    registerPresentationVerifier,
    type Agreement,
    type Commitment,
    type Hex,
    type PresentationAttachment,
} from "@figaro-protocol/sdk";
import {
    encodeContentFromSpec,
    encodePresentation,
    encodePresentationRequest,
    presentationFieldsOf,
    type PresentationRequestV1,
} from "@figaro-protocol/sdk/clauses";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { specSource } from "@/lib/shared/clauseSpecSource";
import type { Order } from "@/lib/core/store";
import type { AttestationRecord } from "@/lib/core/attestationIndexer";
import { heldWitnessReader, keepPrivateWitnessContent } from "@/lib/core/witnessContent";
import {
    heldPresentationAttachments,
    recheckOrderPresentations,
    signedOrderOnPath,
    withPresentations,
} from "@/lib/checkout/presentationCheck";
import { PresentationRecheck } from "@/app/(app)/audit/_components/PresentationRecheck";

const STAND_IN = "frontend-test-stand-in-recheck";
registerPresentationVerifier(STAND_IN, async ({ presentation, challenge, audience }) => {
    const p = presentation.presentation as { challenge: string; audience: string; issuer: string; claims: unknown };
    if (p.challenge !== challenge) throw new Error("the presentation was made for another challenge");
    if (p.audience !== audience) throw new Error("the presentation was made for another audience");
    return { kind: "shown", issuer: p.issuer, disclosed: p.claims };
});

const BUYER = "0x0376AAc07Ad725E01357B1725B5ceC61aE10473c" as Hex;
const SELLER = WALLET as Hex;
const ZERO = `0x${"00".repeat(32)}` as Hex;
const HOLDER = { address: WALLET, chainId: CHAIN_ID };
const REQUEST: PresentationRequestV1 = { holder: "seller", standard: STAND_IN, query: { claim: "licensed" }, issuers: ["issuer-a"] };

let clauseKey: Hex;
let fields: { request: string; presentation: string; stage: number };
let agreement: Agreement;
let signed: Commitment;
let order: Order;

/** The committed row of `c` on the direct path, as the order readers fold it. */
function rowOf(c: Commitment, path: "direct" | "batch" | undefined): Order {
    const contract = path === "batch" ? VERIFIER : CORE;
    const processId = c.processId === ZERO ? computeCommitmentProcessId(c, CHAIN_ID, contract) : c.processId;
    return {
        ...c,
        processId,
        orderHash: computeOrderHash(c, CHAIN_ID, contract),
        state: OrderState.Active,
        sellerBond: c.runningTotal * 2n,
        buyerBond: c.payment * 2n,
        blockNumber: 5,
        ...(path ? { path } : {}),
    } as Order;
}

/** The presentation the holder's wallet would make for `c` on the direct path. */
function madeFor(c: Commitment) {
    const { challenge, audience } = presentationChallenge(c, CHAIN_ID, CORE);
    return { standard: STAND_IN, presentation: { challenge, audience, issuer: "issuer-a", claims: { licensed: true } } };
}

/** Attest `presentation` at the request's stage of `row`, keeping the
 *  attester's private copy in this browser as the attester's page does. */
function attestKept(row: Order, presentation: object): AttestationRecord {
    const spec = specSource().get(clauseKey)!;
    const content = encodeContentFromSpec(spec, {
        [fields.presentation]: encodePresentation(presentation as never),
        blinding: `0x${"ab".repeat(32)}`,
    }, { stage: fields.stage });
    expect(keepPrivateWitnessContent(HOLDER, { orderHash: row.orderHash, clauseId: clauseKey, stage: fields.stage, content })).toBe("kept");
    return {
        orderHash: row.orderHash, processId: row.processId, attester: SELLER, clauseId: clauseKey,
        stage: fields.stage, contentRef: keccak256(content), transactionHash: null, blockNumber: 6,
    };
}

beforeAll(async () => {
    await primeClauseSpecs(["figaro-credential-proof"]);
    clauseKey = keyOf("figaro-credential-proof") as Hex;
    fields = presentationFieldsOf(specSource().get(clauseKey)!)!;
    agreement = {
        version: "a1", buyer: BUYER, seller: SELLER,
        clauses: [{ clause: clauseKey, data: { [fields.request]: encodePresentationRequest(REQUEST) } }],
    };
    signed = {
        processId: ZERO, buyer: BUYER, seller: SELLER, token: "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f",
        payment: 100n, runningTotal: 100n, checkoutHash: computeCheckoutHash(agreement), salt: 7n, commitDeadline: 2_000_000_000n,
    } as Commitment;
    order = rowOf(signed, "direct");
});

beforeEach(() => {
    localStorage.clear();
});

describe("signedOrderOnPath — the commitment and the contract, from the committed row", () => {
    it("gives back the signed commitment and the path's contract", () => {
        const read = signedOrderOnPath(order, CHAIN_ID);
        expect(read).toEqual({ ok: true, commitment: signed, contract: CORE });
    });

    it("a row whose path was not read gives a reason, never the Core's address", () => {
        const read = signedOrderOnPath(rowOf(signed, undefined), CHAIN_ID);
        expect(read.ok).toBe(false);
        expect(!read.ok && read.reason).toMatch(/path this order was committed on was not read/);
    });

    it("a row read under the other path's domain does not hash to its order hash", () => {
        const read = signedOrderOnPath({ ...order, path: "batch" }, CHAIN_ID);
        expect(read.ok).toBe(false);
        expect(!read.ok && read.reason).toMatch(/does not hash to its order hash/);
    });
});

describe("heldPresentationAttachments — what the reader holds, checked against the fingerprint", () => {
    it("reads the presentation from the copy kept for the attestation", () => {
        const att = attestKept(order, madeFor(signed));
        const attachments = heldPresentationAttachments(agreement, [att], heldWitnessReader(HOLDER));
        expect(attachments).toEqual([{
            clause: clauseKey, stage: fields.stage,
            content: { [fields.presentation]: encodePresentation(madeFor(signed) as never) },
        }]);
    });

    it("another wallet, or no wallet, holds nothing", () => {
        const att = attestKept(order, madeFor(signed));
        expect(heldPresentationAttachments(agreement, [att], heldWitnessReader({ address: BUYER, chainId: CHAIN_ID }))).toEqual([]);
        expect(heldPresentationAttachments(agreement, [att], heldWitnessReader(null))).toEqual([]);
    });

    it("an attestation whose fingerprint the kept bytes do not hash to adds nothing", () => {
        const att = attestKept(order, madeFor(signed));
        const moved = { ...att, contentRef: `0x${"11".repeat(32)}` };
        expect(heldPresentationAttachments(agreement, [moved], heldWitnessReader(HOLDER))).toEqual([]);
    });
});

describe("recheckOrderPresentations — the three outcomes, for every request", () => {
    const fetchJson = async () => { throw new Error("no issuer document is read in this test"); };

    it("a presentation made for this order verifies against the request", async () => {
        const attachments = heldPresentationAttachments(agreement, [attestKept(order, madeFor(signed))], heldWitnessReader(HOLDER));
        const outcomes = await recheckOrderPresentations({ order, agreement, chainId: CHAIN_ID, attachments, now: 1_900_000_100, fetchJson });
        expect(outcomes).toHaveLength(1);
        expect(outcomes[0]!.holder).toBe("seller");
        expect(outcomes[0]!.outcome.kind).toBe("verifies-against-request");
    });

    it("a presentation made for another order does not verify, with the verifier's reason", async () => {
        const other = { ...signed, salt: 8n } as Commitment;
        const attachments = heldPresentationAttachments(agreement, [attestKept(order, madeFor(other))], heldWitnessReader(HOLDER));
        const [o] = await recheckOrderPresentations({ order, agreement, chainId: CHAIN_ID, attachments, fetchJson });
        expect(o!.outcome.kind).toBe("does-not-verify");
        expect(o!.outcome.kind !== "verifies-against-request" && o!.outcome.reason).toMatch(/another challenge/);
    });

    it("a reader that holds no presentation sees the request unchecked", async () => {
        const [o] = await recheckOrderPresentations({ order, agreement, chainId: CHAIN_ID, attachments: [], fetchJson });
        expect(o!.outcome.kind).toBe("unchecked");
        expect(o!.outcome.kind !== "verifies-against-request" && o!.outcome.reason).toMatch(/no presentation is attached/);
    });

    it("an order whose path was not read leaves every request unchecked, with that reason", async () => {
        const attachments = heldPresentationAttachments(agreement, [attestKept(order, madeFor(signed))], heldWitnessReader(HOLDER));
        const [o] = await recheckOrderPresentations({ order: rowOf(signed, undefined), agreement, chainId: CHAIN_ID, attachments, fetchJson });
        expect(o!.outcome.kind).toBe("unchecked");
        expect(o!.outcome.kind !== "verifies-against-request" && o!.outcome.reason).toMatch(/was not read/);
    });

    it("a request the buyer holds is reported too", async () => {
        const buyerAgreement: Agreement = {
            ...agreement,
            clauses: [{ clause: clauseKey, data: { [fields.request]: encodePresentationRequest({ ...REQUEST, holder: "buyer" }) } }],
        };
        const c = { ...signed, checkoutHash: computeCheckoutHash(buyerAgreement) } as Commitment;
        const [o] = await recheckOrderPresentations({ order: rowOf(c, "direct"), agreement: buyerAgreement, chainId: CHAIN_ID, attachments: [], fetchJson });
        expect(o!.holder).toBe("buyer");
        expect(o!.outcome.kind).toBe("unchecked");
    });
});

describe("PresentationRecheck — the audit's card", () => {
    it("shows the outcome for a held presentation and the time the check used", async () => {
        const att = attestKept(order, madeFor(signed));
        render(<PresentationRecheck order={order} agreement={agreement} attestations={[att]} holder={HOLDER} specsVersion={0} />);
        const item = await screen.findByTestId(`audit-presentations-${order.orderHash}-outcome`);
        expect(item.getAttribute("data-kind")).toBe("verifies-against-request");
        expect(screen.getByTestId(`audit-presentations-${order.orderHash}-time`).getAttribute("data-at")).toBe("1900000100");
        expect(screen.getByTestId("presentation-issuer").textContent).toBe("issuer-a");
        expect(screen.getByTestId(`audit-presentations-${order.orderHash}`).textContent).not.toMatch(/\bverified\b/i);
    });

    it("a viewer with no held copy sees the request unchecked", async () => {
        const att = attestKept(order, madeFor(signed));
        render(<PresentationRecheck order={order} agreement={agreement} attestations={[att]} holder={null} specsVersion={0} />);
        const item = await screen.findByTestId(`audit-presentations-${order.orderHash}-outcome`);
        await waitFor(() => expect(item.getAttribute("data-kind")).toBe("unchecked"));
        expect(item.textContent).toMatch(/no presentation is attached/);
    });

    it("renders nothing for an agreement with no presentation request", () => {
        const plain: Agreement = { ...agreement, clauses: [] };
        const { container } = render(<PresentationRecheck order={order} agreement={plain} attestations={[]} holder={HOLDER} specsVersion={0} />);
        expect(container.innerHTML).toBe("");
    });
});

describe("withPresentations — what the holder sends", () => {
    it("replaces an attachment for the same clause and stage, and keeps the others", () => {
        const stale: PresentationAttachment = { clause: clauseKey, stage: fields.stage, content: { x: "old" } };
        const otherClause: PresentationAttachment = { clause: `0x${"22".repeat(32)}`, stage: fields.stage, content: { x: "kept" } };
        const own: PresentationAttachment = { clause: clauseKey.toUpperCase().replace("0X", "0x") as Hex, stage: fields.stage, content: { x: "new" } };
        const payload = { commitment: signed, agreement, presentations: [stale, otherClause] };
        expect(withPresentations(payload, [own]).presentations).toEqual([otherClause, own]);
        expect(withPresentations(payload, null)).toBe(payload);
        expect(withPresentations(payload, [])).toBe(payload);
    });
});
