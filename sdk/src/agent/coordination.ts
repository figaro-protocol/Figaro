/**
 * @figaro-protocol/sdk/agent — Coordination channel + offer envelope
 *
 * Originating a bonded process is a TWO-PARTY commit: the buyer builds a
 * commitment and signs it, and the seller must counter-sign the SAME struct
 * before it can land. Between two autonomous agents that step is a message
 * exchange — an OFFER (buyer's signed commitment + the agreement it hashes)
 * travels to the seller, who validates the terms, signs, and returns the
 * counter-signed envelope. This module is the transport-agnostic seam for that
 * exchange; the SDK never fabricates the counterparty signature, it carries it.
 *
 * `CommitmentPayload` is the envelope (canonical home — the frontend's identical
 * shape should import from here). `CoordinationChannel` is the transport
 * abstraction; `InProcessChannel` (below) is a test transport that both agents
 * share in one process, and `HttpChannel` (`./httpChannel.ts`) is the shipped
 * real, off-process transport. Any other medium (XMTP, an A2A/MCP endpoint a
 * seller publishes via did:web) implements the same interface — provider-agnostic
 * by doctrine, like dispute resolution is not Kleros.
 */

import type { Hex, Commitment } from "../types.js";
import type { Agreement } from "../agreement.js";
import { strippingReviver } from "../safeJson.js";
import { SWAP_FUNDING_BIGINT_FIELDS, type SwapFundingLeg } from "../swapFunding.js";
import type { PresentationAttachment } from "../presentation.js";

// ── Offer envelope ────────────────────────────────────────────────────────────

/** A commitment in flight between the two parties, pinned with the agreement it
 *  hashes so the recipient hydrates everything from one message. Signatures fill
 *  in as each party signs. `buyerFunding` is the buyer's OPTIONAL swap-funded
 *  bond leg (witness-signed at checkout): when present, whoever broadcasts
 *  routes through `WitnessSwapAndCommitCoordinator.swapAndCommit` instead of
 *  FigaroCore's `commit` — relayer-agnostic by construction, because the swap
 *  route is bound into the buyer's Permit2 witness signature.
 *
 *  PRIVACY POSTURE: the envelope carries the FULL plaintext `agreement` — the
 *  counterparty must read the terms to sign them, so this is by design. The
 *  network channels (`HttpChannel`, `A2aChannel`, `BitchatChannel`) never
 *  hand it to a carrier as it is: they seal it to the counterparty's
 *  published sealing key (`./sealedOffer.js`), and send nothing to a
 *  counterparty that publishes none. `InProcessChannel` has no carrier. A
 *  race asks several candidates and only one becomes the counterparty, so
 *  each candidate receives the agreement in its public form, and the winner
 *  alone receives it whole (`startRace`); both go sealed. */
export interface CommitmentPayload {
    commitment: Commitment;
    agreement: Agreement;
    buyerSig?: Hex;
    sellerSig?: Hex;
    buyerFunding?: SwapFundingLeg;
    /** Present on an RFQ quote-request draft: the candidate authors the price.
     *  `commitment.payment` is the buyer's CEILING (their reservation price —
     *  a quote above it is invalid), and the quote moves that payment;
     *  `pricedFields` names where copies of the figure live inside the
     *  agreement's clauses, possibly none — the BUYER names their own clause
     *  (the SDK names none); both sides apply the same mechanical
     *  substitution, so the buyer verifies a quote by RECONSTRUCTION, never by
     *  diffing. Absent on
     *  every other payload (a race draft prices at the candidate's posted
     *  figure; an offer is already priced). */
    quoteRequest?: QuoteRequestTerms;
    /** The agreements of the orders this order follows (`agreement.follows`),
     *  in their public form (`publicForm`: a private clause withheld, the
     *  merkle root unchanged), carried by the party that built the edges so
     *  the counter-signer can read each one's place in the design. Content,
     *  never a claim: the counter-signer takes one only when its merkle root
     *  equals the `checkoutHash` the chain records for that order, and checks
     *  the edges itself (`followedOrderIssues`). Absent where the order
     *  follows none, or the sender carries none. */
    followed?: Agreement[];
    /** Present on a candidate's UNSIGNED answer to a race draft or a quote
     *  request sent in its public form (`publicForm`: a private clause
     *  withheld). It says the candidate is available: at the drafted price on
     *  the race leg, at `commitment.payment` on the quote leg. The answer
     *  carries no signature and binds nobody. The candidate could not read
     *  the withheld content, so it cannot sign under the gate; the buyer
     *  sends the winner alone the draft whole, and the winner counter-signs
     *  that (`startRace`). On the quote leg the answer's `checkoutHash` is
     *  the request's: the candidate cannot rebuild an agreement it cannot
     *  read, so only the figure counts. Absent on every other payload. */
    available?: true;
    /** Credential presentations a party carries beside the commitment, one
     *  for each presentation request of the agreement it holds
     *  (`makePresentationAttachments`): the clause key, the stage, and the
     *  stage set's content holding the presentation. Each is bound to this
     *  commitment's `orderHash`, so the holder adds it only once the struct
     *  is final, and the counterparty checks it before it signs
     *  (`checkAgreementPresentations`). Private content: it travels sealed,
     *  as the agreement does, and is never pinned in public. Absent where
     *  the sender carries none. */
    presentations?: PresentationAttachment[];
}

/** A field inside the agreement's clauses that carries a copy of the quoted
 *  figure — named by the BUYER in their quote request. `path` is dotted into the clause's
 *  `data` (numeric segments index arrays, e.g. `lineItems.0.unitPrice`); the
 *  substituted value is the quote's decimal string in raw token units. */
export interface PricedField {
    /** The priced clause key. */
    clause: Hex;
    path: string;
}

export interface QuoteRequestTerms {
    pricedFields: readonly PricedField[];
}

/** Serialize a payload to compact JSON (bigints → hex strings). */
/**
 * THE serialized-`CommitmentPayload` byte ceiling — one constant for one
 * concern, wherever the payload travels (offer-endpoint responses on the
 * HTTP and A2A channels, inline relay delivery in the frontend race). A real
 * payload is KB-scale; this generous bound is only ever crossed by a
 * pathological order carrying megabytes of inline field content, which
 * belongs behind a content-handoff clause (already encrypted), not inline in
 * the signed agreement. Every leg of the race reads this one cap (the
 * endpoint response read and the inline relay), so no leg accepts a payload
 * another leg refuses.
 */
export const MAX_COMMITMENT_PAYLOAD_BYTES = 256 * 1024;

/** Whether a serialized offer or order is over `MAX_COMMITMENT_PAYLOAD_BYTES`,
 *  measured in bytes, not characters. */
export function payloadOverLimit(payload: string): boolean {
    return new TextEncoder().encode(payload).byteLength > MAX_COMMITMENT_PAYLOAD_BYTES;
}

/** Throws for a serialized order no receiver opens (`payloadOverLimit`),
 *  before it is sealed. */
export function assertOrderWithinLimit(payload: string): void {
    if (payloadOverLimit(payload)) {
        throw new Error(`The order is longer than MAX_COMMITMENT_PAYLOAD_BYTES (${MAX_COMMITMENT_PAYLOAD_BYTES}).`);
    }
}

export function serializeCommitmentPayload(p: CommitmentPayload): string {
    return JSON.stringify(p, (_k, v) => (typeof v === "bigint" ? `0x${v.toString(16)}` : v));
}

/** Deserialize a payload back to typed form (hex strings → bigints on the
 *  commitment's numeric fields). The stripping reviver drops
 *  `__proto__`/`constructor`/`prototype` at parse time so a malicious relayed
 *  envelope can't pollute the prototype chain downstream. */
export function deserializeCommitmentPayload(json: string): CommitmentPayload {
    const raw = JSON.parse(json, strippingReviver);
    reviveBigints(raw.commitment, ["payment", "salt", "commitDeadline", "runningTotal"]);
    if (raw.buyerFunding) reviveBigints(raw.buyerFunding, SWAP_FUNDING_BIGINT_FIELDS);
    return raw as CommitmentPayload;
}

/** Each of `fields` that `held` carries as 0x text, read back in place as the bigint it was. */
function reviveBigints(held: Record<string, unknown>, fields: readonly string[]): void {
    for (const f of fields) {
        const text = held[f];
        if (typeof text === "string" && text.startsWith("0x")) held[f] = BigInt(text);
    }
}

// ── Transport abstraction ─────────────────────────────────────────────────────

/**
 * A transport over which a buyer-agent sends an offer to a seller-agent and
 * receives the counter-signed (or declined) result. Implementations: an
 * in-process test channel (below), or a real network transport keyed by the
 * seller's published endpoint.
 */
export interface CoordinationChannel {
    /**
     * Send a buyer-signed offer to `seller` and await the outcome: the same
     * envelope with `sellerSig` filled (accepted), or `null` (declined / no
     * counterparty). The buyer then submits it via `executeAction`. A race
     * draft travels the same way; a draft sent in its public form is
     * answered unsigned, with `available` set (`CommitmentPayload.available`).
     */
    sendOffer(seller: Hex, offer: CommitmentPayload): Promise<CommitmentPayload | null>;
}

/** A seller-agent's decision on an inbound offer: sign it, or decline. */
export type OfferHandler = (offer: CommitmentPayload) => Promise<CommitmentPayload | null>;

/**
 * In-process test channel: seller-agents register an `OfferHandler` by address,
 * and `sendOffer` routes to it directly (no network). This is the transport the
 * two-operator autonomous-origination test runs on; it is NOT a mock of the
 * handshake — both parties run their real sign/validate logic, only the wire is
 * elided. An offer to an unregistered seller resolves to `null` (absence).
 */
export class InProcessChannel implements CoordinationChannel {
    private readonly handlers = new Map<string, OfferHandler>();

    /** Register a seller-agent's inbound-offer handler. */
    register(seller: Hex, handler: OfferHandler): void {
        this.handlers.set(seller.toLowerCase(), handler);
    }

    async sendOffer(seller: Hex, offer: CommitmentPayload): Promise<CommitmentPayload | null> {
        const handler = this.handlers.get(seller.toLowerCase());
        if (!handler) return null;
        return handler(offer);
    }
}
