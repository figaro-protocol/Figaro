/**
 * @figaro-protocol/sdk/agent — The dispatch race: market formation with zero contracts.
 *
 * Countersign-first choreography. An unbound
 * sub-order position is filled by racing the market instead of a manual pick:
 * the buyer sends the SAME draft order to k candidate sellers — each
 * draft naming that candidate as `seller` at the candidate's own posted
 * catalog price — candidates countersign to signal availability, and the
 * buyer signs EXACTLY ONE winner. The buyer's single signature is
 * simultaneously the selection event and the seller-address answer; losing
 * countersignatures the buyer never signs expire inert at the struct
 * `deadline`, and an unfunded winner reverts at `commit` (FigaroCore pulls the
 * seller bond), so the remaining countersignatures form a fallback ladder.
 * Falling back is a second buyer signature, and any wallet holding both
 * signatures may commit either order until its `deadline`: the unfunded
 * winner's stays committable should its seller fund it. At a sub-order
 * position FigaroCore admits at most one of the two (each names an
 * `runningTotal` built on the process as it stood before either);
 * at a root position it may admit both.
 *
 * This is the SELLER-SIGNS-FIRST leg — deliberately the inverse of the
 * origination handshake (`buildBuyerOffer` → `counterSignOffer`), whose
 * validators require a buyer signature to exist. A draft carries NO signatures:
 * nothing about it binds anyone, and it cannot be broadcast (FigaroCore needs
 * both signatures), so a candidate's countersignature exposes them to exactly
 * the trade they quoted, bounded by `deadline`.
 *
 * A draft whose agreement holds a private clause goes to the candidates in
 * its public form, and the race takes two steps: each candidate answers
 * unsigned, and the winner alone receives the draft whole and counter-signs
 * it (`startRace`). A private clause's content reaches the counterparty
 * alone.
 *
 * The race window (how long the buyer waits) and k (how many candidates) are
 * caller policy — checkout-time buyer behavior, never a stored field on the
 * payload, the process design, or any profile.
 */

import type { WalletClient } from "viem";
import { buildDomain, hashCommitmentStruct, readChainTimestamp } from "../commitments.js";
import { computeCheckoutHash, type Agreement, type AgreementProvenance } from "../agreement.js";
import { hexEqual, type Hex, type Address, type Commitment } from "../types.js";
import type { CommitmentPayload, CoordinationChannel, PricedField, QuoteRequestTerms } from "./coordination.js";
import { checkDeadlineCap, checkOfferPolicy, withinOfferPolicy, checkPayloadTerms, checkSellerSignature, countersignUnderFloors, gateSellerLeg, blindedRootAgreement, buildRootCommitment, readOfferDesign, requireSpecs, signCommitmentAs, verifyRaceReply, type OfferCheck, type OfferPolicy, type SellerSignCtx } from "./originate.js";

// One owner for the reply check: the offer loops and the race both use it.
export { verifyRaceReply };
import { assertAgreementSignable, publicForm, type SpecSource } from "../projection.js";
import { derivePricedFields } from "../checkoutPlan.js";
import type { HydratedProcessDesign } from "../process.js";
import type { MemberProfileReader } from "../memberProfile.js";

/** Why a payload is not a race draft, or null when it is one: a draft carries
 *  no signature and is not itself an answer. */
function draftShapeRefusal(payload: CommitmentPayload): string | null {
    if (payload.buyerSig) return "payload carries a buyer signature — an offer, not a race draft";
    if (payload.sellerSig) return "payload already carries a seller signature";
    if (payload.available) return "payload is a candidate's answer, not a draft";
    return null;
}

/** What both draft checks take, `validateDraft` and `validatePublicDraft`. */
type DraftCheckArgs = [
    draft: CommitmentPayload,
    expectedSeller: Address,
    policy?: OfferPolicy,
    specs?: SpecSource,
    design?: HydratedProcessDesign | null,
    readProfile?: MemberProfileReader,
];

/** The one path of both draft checks: the draft's shape, the public form's own
 *  refusals, then the payload's terms in that form. */
async function checkDraft(
    form: "whole" | "public",
    [draft, expectedSeller, policy, specs, design = null, readProfile]: DraftCheckArgs,
): Promise<OfferCheck> {
    const notADraft = draftShapeRefusal(draft);
    if (notADraft) return { ok: false, reason: notADraft };
    if (form === "public") {
        if (!withholdsContent(draft.agreement)) {
            return { ok: false, reason: "the draft withholds no clause — a whole draft is countersigned (validateDraft)" };
        }
        if (!specs) return { ok: false, reason: "no clause specs given — a draft's clauses cannot be checked" };
    }
    return checkPayloadTerms(draft, expectedSeller, "draft", policy, specs, design, readProfile, form);
}

/**
 * Structural validation a candidate MUST run before countersigning a race
 * draft — the draft-shaped sibling of `validateOffer`. A draft is UNSIGNED by
 * definition: a payload already carrying a buyer signature is an offer and
 * belongs to the origination handshake, so it is rejected here to keep the two
 * legs distinct (a draft order is an order no party has signed yet; a draft
 * agreement or process design is the designer's, before registration).
 *
 * Checks: no signatures present, the draft names me as seller, the agreement
 * hashes to the committed `checkoutHash` (the sender cannot pin one agreement
 * and commit another), and the agreement's parties match the commitment. With
 * `specs`, ALSO runs the merkle-leaf seam (`assertAgreementSignable` —
 * sdk/README.md § "Projection: from Composed Clauses to the Hashed
 * Agreement"), exactly as
 * `validateOffer` does: a draft whose clause breaks its spec, or whose
 * denomination pin contradicts the token the candidate would bond against, is
 * refused before any signature. ALWAYS checks,
 * as `validateOffer` does, that the candidate has bound the process design the draft
 * instantiates (`checkSellerBindsProcessDesign`, the candidate's OWN profile read
 * through `readProfile` at acceptance time); a draft with no provenance leaf,
 * no reader, or an unreadable or unbinding profile is refused. With a
 * `policy`, ALSO applies the operator's economic floor (root-shape, token
 * allowlist, magnitude cap) — the same floor `validateOffer` applies, reached
 * here through it.
 */
export function validateDraft(...args: DraftCheckArgs): Promise<OfferCheck> {
    return checkDraft("whole", args);
}

/**
 * Candidate validates an inbound race draft and countersigns, or declines.
 * `wallet` is the candidate. Mirrors `counterSignOffer`'s two operator-supplied
 * opt-IN floors — autonomy is never the default:
 *   - ECONOMIC FLOOR: countersigning exposes the candidate to being committed
 *     at the draft's `payment`/`runningTotal` in its `token`
 *     until `deadline`, so with NO `policy` the draft is declined, and a
 *     deadline past the policy's cap from `ctx.chainNow` (absent → every
 *     draft) is declined (`checkDeadlineCap`).
 *   - REFUSE-ALL FLOOR: a clean draft countersigns ONLY when an explicit
 *     `accept` returns true.
 * A malformed/tampered draft, or one under a process design the candidate has not
 * bound (`validateDraft`), THROWS — the candidate never countersigns it. There
 * is no buyer signature to verify; that is the point.
 *
 * SPEC FLOOR: `specs` is required. The anti-tamper gate runs the merkle-leaf
 * seam (`validateDraft`'s `assertAgreementSignable` check), the same treatment
 * `counterSignOffer` gives a signed offer: a draft whose terms contradict the
 * struct the candidate would bond against THROWS before any signature.
 * Without `specs` it THROWS.
 */
export async function counterSignDraft(
    wallet: WalletClient,
    draft: CommitmentPayload,
    ctx: SellerSignCtx,
    specs: SpecSource,
    accept?: (draft: CommitmentPayload) => boolean,
    policy?: OfferPolicy,
    design: HydratedProcessDesign | null = null,
    readProfile?: MemberProfileReader,
): Promise<CommitmentPayload | null> {
    await gateSellerLeg(wallet, "counterSignDraft", "the draft", draft, validateDraft, specs, design, readProfile);
    if (draft.quoteRequest) {
        throw new Error("counterSignDraft: payload is a quote request — the candidate prices it via quoteDraft, never countersigns the ceiling");
    }

    return countersignUnderFloors(wallet, draft, ctx, policy, accept, "counterSignDraft");
}

/** A verified countersigned reply, paired with the draft it answers. */
export interface RaceReply {
    draft: CommitmentPayload;
    reply: CommitmentPayload;
}

// ── The public form: what a candidate receives ───────────────────────────────
//
// A race asks several candidates, and only one becomes the counterparty. A
// private clause's content goes to the counterparty alone (docs/DATA_LAYER.md
// § "A private fingerprint carries a blinding value"), so each candidate
// receives the draft in its public form: every private clause withheld, its
// fingerprint in place of its content, the merkle root unchanged. The sign
// gate refuses a clause it cannot read, so a candidate answers that form
// UNSIGNED (`CommitmentPayload.available`). The buyer ranks the answers and
// sends the winner alone the draft whole; the winner passes the full gate and
// counter-signs it, or the buyer asks the next answer (`startRace`). A draft
// that withholds nothing travels whole and is countersigned in one step.

/** True when some clause of the agreement carries its fingerprint in place of
 *  its content: a draft in its public form, which a candidate answers
 *  unsigned and never counter-signs. */
export function withholdsContent(agreement: Agreement): boolean {
    return agreement.clauses.some((clauseEntry) => clauseEntry.data === undefined);
}

/** What a race sends a candidate for `draft`: the draft in its public form
 *  (`publicForm`) when that form withholds a clause, else the draft itself.
 *  The commitment is the same either way: a withheld clause enters the
 *  merkle root by its fingerprint. A clause whose spec `specs` does not hold
 *  is withheld, the fail-closed side. */
export function candidateForm(draft: CommitmentPayload, specs: SpecSource): CommitmentPayload {
    const agreement = publicForm(draft.agreement, specs);
    return withholdsContent(agreement) ? { ...draft, agreement } : draft;
}

/**
 * What a candidate checks of a race draft or a quote request that arrives in
 * its public form, before it answers. The sibling of `validateDraft`: no
 * signature present, not itself an answer, at least one clause withheld (a
 * draft that withholds nothing is countersigned through `validateDraft`), it
 * names me as seller, the agreement hashes to the committed `checkoutHash`,
 * the parties match, the candidate has bound the design the draft names, and
 * every clause it can read passes the gate's checks
 * (`validatePublicFormAgreement`). With a `policy`, the economic floor too.
 * It signs nothing and stands in for no gate.
 */
export function validatePublicDraft(...args: DraftCheckArgs): Promise<OfferCheck> {
    return checkDraft("public", args);
}

/** A candidate's unsigned answer to `draft` in its public form: available at
 *  the drafted price, or, given `quote`, at that figure. The quote moves
 *  `payment` and the `runningTotal` built on it, as `buildCounterDraft` does;
 *  the `checkoutHash` stays the request's, since the candidate cannot rebuild
 *  an agreement it cannot read. The answer binds nobody. */
export function availabilityAnswer(draft: CommitmentPayload, quote?: bigint): CommitmentPayload {
    const commitment = quote === undefined ? draft.commitment : atFigure(draft.commitment, quote);
    return { commitment, agreement: draft.agreement, available: true };
}

/** Whether `q` is a figure a quote on `draft` may carry: a bigint, at least 1
 *  and at most the ceiling. A pricing function that returns nothing, and a
 *  figure that arrives as text or a number, are not one. */
function withinCeiling(q: unknown, draft: CommitmentPayload): q is bigint {
    return typeof q === "bigint" && q >= 1n && q <= draft.commitment.payment;
}

/** The commitment at figure `q`: `payment` is `q`, and the `runningTotal`
 *  keeps the same base before this order. Every other field is the
 *  commitment's own. */
function atFigure(commitment: Commitment, q: bigint): Commitment {
    return { ...commitment, payment: q, runningTotal: commitment.runningTotal - commitment.payment + q };
}

/**
 * Candidate answers a race draft or a quote request in its public form, or
 * declines. The same floors as `counterSignDraft` and `quoteDraft`, all
 * opt-in: no `policy`, a commitment outside it, or a deadline past its cap
 * from `ctx.chainNow` declines; on the race leg an `accept` that is absent or
 * says no declines; on the quote leg a pricing function that is absent,
 * returns no bigint, or a figure under 1 or above the ceiling declines. A draft
 * that fails `validatePublicDraft` THROWS. It signs nothing: the candidate
 * counter-signs only the whole draft, if the buyer sends it.
 */
export async function answerPublicDraft(
    wallet: WalletClient,
    draft: CommitmentPayload,
    ctx: SellerSignCtx,
    specs: SpecSource,
    decide: { accept?: (draft: CommitmentPayload) => boolean; quote?: (draft: CommitmentPayload) => bigint | null },
    policy?: OfferPolicy,
    design: HydratedProcessDesign | null = null,
    readProfile?: MemberProfileReader,
): Promise<CommitmentPayload | null> {
    await gateSellerLeg(wallet, "answerPublicDraft", "the draft", draft, validatePublicDraft, specs, design, readProfile);
    if (!withinOfferPolicy(draft.commitment, policy, ctx.chainNow)) return null;
    if (draft.quoteRequest) {
        const q = decide.quote ? decide.quote(draft) : null;
        if (!withinCeiling(q, draft)) return null;
        return availabilityAnswer(draft, q);
    }
    if (!decide.accept || !decide.accept(draft)) return null;
    return availabilityAnswer(draft);
}

/**
 * Buyer-side check of an unsigned answer to `sent`, the public form the buyer
 * sent. It carries `available` and no signature. On the race leg its
 * commitment is exactly the one sent; on the quote leg it is the one sent
 * with the figure moved (`availabilityAnswer`), the figure at least 1 and at
 * most the ceiling. The answer's agreement is never read: the buyer holds the
 * draft whole.
 */
export function verifyAvailabilityAnswer(answer: CommitmentPayload, sent: CommitmentPayload, quote: boolean): OfferCheck {
    if (answer.available !== true) return { ok: false, reason: "the answer does not say the candidate is available" };
    if (answer.buyerSig || answer.sellerSig) return { ok: false, reason: "an answer to a public-form draft carries no signature" };
    const q = answer.commitment.payment;
    if (quote && !withinCeiling(q, sent)) return { ok: false, reason: "the quoted figure is outside the request's floor and ceiling" };
    const expected = availabilityAnswer(sent, quote ? q : undefined).commitment;
    if (hashCommitmentStruct(answer.commitment) !== hashCommitmentStruct(expected)) {
        return { ok: false, reason: "the answer's commitment is not the one sent" };
    }
    return { ok: true };
}

/** The entries cheapest reply first, ties in arrival order (the sort is
 *  stable). */
function cheapestFirst(entries: readonly RaceReply[]): RaceReply[] {
    return [...entries].sort((a, b) => {
        const pa = a.reply.commitment.payment;
        const pb = b.reply.commitment.payment;
        return pa < pb ? -1 : pa > pb ? 1 : 0;
    });
}

/**
 * Cheapest countersigner wins — the default selection rule (buyer override is
 * a surface concern, not this function's). Ties break by arrival order (array
 * order), keeping selection deterministic for a given collection sequence.
 * Returns null when no replies arrived. Callers pass only VERIFIED replies
 * (`verifyRaceReply` / `verifyQuoteReply`); this function ranks, it does not
 * re-verify.
 */
export function selectRaceWinner(replies: readonly RaceReply[]): RaceReply | null {
    return cheapestFirst(replies)[0] ?? null;
}

// ── RFQ — the quote leg: the CANDIDATE authors the price ─────────────────────
//
// The race asks "available at your posted price?"; RFQ asks "at what price are
// you available?" — bespoke jobs and thin markets, where no posted catalog
// figure fits. Same choreography, one inversion: the request draft goes out at
// the buyer's CEILING (their reservation price), the candidate returns a
// COUNTER-DRAFT re-priced at their quote, and the buyer verifies it by
// RECONSTRUCTION — applying the same mechanical substitution to their own
// draft and requiring hash-for-hash equality — so a quote can change the
// price and NOTHING else. Cheapest verified quote wins (`selectRaceWinner`),
// the buyer signs exactly one, and the winner's countersignature is already on
// the struct. No contract, no clause, agent-mediated.

/**
 * Apply the quote to the agreement — the ONE mechanical substitution both
 * sides share (the candidate builds the counter-draft with it; the buyer
 * rebuilds the expectation with it). Each priced field — named by the BUYER
 * in the request; the SDK names no clause — is set to the quote's decimal
 * string in raw token units. The quoted figure itself is the commitment's
 * payment (`buildCounterDraft`), so an empty list leaves the agreement as it
 * is. Throws on a missing clause or path: a request pricing a field the
 * agreement doesn't carry is malformed.
 */
export function substitutePricedValue(
    agreement: Agreement,
    pricedFields: readonly PricedField[],
    value: bigint,
): Agreement {
    let clauseEntries = agreement.clauses;
    for (const field of pricedFields) {
        const index = clauseEntries.findIndex((s) => hexEqual(s.clause, field.clause));
        if (index === -1) throw new Error(`substitutePricedValue: agreement has no "${field.clause}" clauseEntry`);
        // A clause's data root is an object by type, so the immutable set
        // returns an object here — the array branch only occurs mid-path.
        const data = setAtPath(clauseEntries[index].data, field.path.split("."), value.toString()) as Record<string, unknown>;
        clauseEntries = clauseEntries.map((s, i) => (i === index ? { ...s, data } : s));
    }
    return { ...agreement, clauses: clauseEntries };
}

/** Immutable set at a dotted path (numeric segments index arrays). Throws if
 *  any intermediate is missing — substitution never invents structure. */
function setAtPath(node: unknown, path: readonly string[], value: string): Record<string, unknown> | unknown[] {
    if (path.length === 0) throw new Error("setAtPath: empty path");
    const [head, ...rest] = path;
    if (Array.isArray(node)) {
        const i = Number(head);
        // `Number("")` is 0 and `Number("0x1")` is 1: an index is written one way.
        if (!Number.isInteger(i) || String(i) !== head || i < 0 || i >= node.length) {
            throw new Error(`substitutePricedValue: no array element "${head}" at the priced path`);
        }
        const next = rest.length === 0 ? value : setAtPath(node[i], rest, value);
        return node.map((v, j) => (j === i ? next : v));
    }
    if (typeof node === "object" && node !== null) {
        const record = node as Record<string, unknown>;
        if (!(head in record)) throw new Error(`substitutePricedValue: no field "${head}" at the priced path`);
        const next = rest.length === 0 ? value : setAtPath(record[head], rest, value);
        return { ...record, [head]: next };
    }
    throw new Error(`substitutePricedValue: the priced path dead-ends at "${head}"`);
}

export interface BuildQuoteRequestParams {
    /** The process design, each agreement's registered agreement hydrated beside
     *  it. */
    processDesign: HydratedProcessDesign;
    buyer: Address;
    /** The candidate this request drafts against — one request per candidate,
     *  each naming its exact counterparty (no counterparty deferral). */
    seller: Address;
    token: Address;
    /** The buyer's CEILING — their reservation price. The draft is built at
     *  it, and a valid quote is ≤ it (the cap rule is enforceable because the
     *  ceiling is inside the drafted struct). */
    ceiling: bigint;
    chainId: number;
    core: Address;
    /** Where copies of the figure live inside the agreement's clauses — the
     *  buyer names their own clause(s), possibly none; the ceiling is
     *  substituted here at build time so draft and quote differ ONLY through
     *  the same substitution. The figure itself is the commitment's payment. */
    pricedFields: readonly PricedField[];
    /** Per-clause overrides merged onto the root agreement's clause bag (the
     *  non-price terms of the job). */
    overrides?: Record<string, Record<string, unknown>>;
    salt?: bigint;
    /** CHAIN-time deadline (readChainTimestamp) — never the machine clock. */
    deadline: bigint;
    /** The clause-spec source the buyer reads its clauses by: the draft
     *  draws each private clause's blinding value here, once, and the quote
     *  keeps it (`buildCounterDraft` substitutes the priced fields alone). */
    specs: SpecSource;
}

/**
 * The unit prices of the agreement's priced lines (`derivePricedFields`, read
 * from each spec's `block.checkout.pricedLines` mark) that `pricedFields`
 * leaves out. A quote moves the payment and every priced field named; a
 * line's unit price left out would keep the figure the request was drafted
 * with beside a payment the quote moved.
 */
function unpricedLineFields(
    agreement: Agreement,
    pricedFields: readonly PricedField[],
    specs: SpecSource,
): PricedField[] {
    return derivePricedFields(agreement.clauses, specs).filter((line) =>
        !pricedFields.some((f) => hexEqual(f.clause, line.clause) && f.path === line.path));
}

/** The fields as a refusal names them. */
const unpricedNames = (fields: readonly PricedField[]) => fields.map((f) => `${f.clause} ${f.path}`).join(", ");

/**
 * Build an RFQ quote-request draft — UNSIGNED (a draft binds nobody), priced
 * at the buyer's ceiling through the SAME substitution the quote will use.
 * Root-order scope, like the origination handshake; a chain-position request
 * is the same payload shape built from the chain walk. Throws when
 * `pricedFields` leaves out the unit price of any priced line the agreement
 * commits (`unpricedLineFields`).
 */
export function buildQuoteRequest(params: BuildQuoteRequestParams): CommitmentPayload {
    const specs = requireSpecs(params.specs, "buildQuoteRequest");
    const instantiated = blindedRootAgreement(params.processDesign, {
        buyer: params.buyer, seller: params.seller, overrides: params.overrides,
    }, specs);
    const unpriced = unpricedLineFields(instantiated, params.pricedFields, specs);
    if (unpriced.length > 0) {
        throw new Error(`buildQuoteRequest: pricedFields leaves out the unit price of ${unpriced.length} priced line(s) (${unpricedNames(unpriced)}); name every one, or the quote moves the payment and leaves those lines at the drafted figure`);
    }
    const agreement = substitutePricedValue(instantiated, params.pricedFields, params.ceiling);
    const domain = buildDomain(params.chainId, params.core);
    const { commitment } = buildRootCommitment({
        buyer: params.buyer,
        seller: params.seller,
        token: params.token,
        payment: params.ceiling,
        checkoutHash: computeCheckoutHash(agreement),
        salt: params.salt,
        commitDeadline: params.deadline,
    }, domain);
    return { commitment, agreement, quoteRequest: { pricedFields: params.pricedFields } };
}

/**
 * Candidate prices an inbound quote request and countersigns the counter-draft,
 * or declines. Mirrors `counterSignDraft`'s opt-IN floors, with a PRICING
 * callback in place of the boolean accept:
 *   - ECONOMIC FLOOR: `policy` bounds the CEILING (the candidate's worst-case
 *     exposure — any valid quote is below it) and the deadline
 *     (`checkDeadlineCap`, from `ctx.chainNow`; absent → decline). No policy
 *     → decline.
 *   - PRICING FLOOR: `quote` is the operator's pricing function — `null`, or
 *     anything that is no bigint, declines; a figure above the ceiling or below the payment floor (≥ 1)
 *     declines. No pricing function → decline. Autonomy is never the default.
 * A malformed/tampered request, or one under a process design the candidate has not
 * bound (`validateDraft`), THROWS, and so does one whose priced fields leave
 * out the unit price of a priced line the agreement commits
 * (`unpricedLineFields`): the candidate would sign that line at the buyer's
 * figure beside its own payment. The counter-draft is built through the
 * same substitution the buyer will reconstruct with — the quote changes the
 * price and nothing else, by construction.
 *
 * SPEC FLOOR: `specs` is required. The anti-tamper gate runs the merkle-leaf
 * seam on the inbound request (`validateDraft`'s `assertAgreementSignable`
 * check), and the outbound counter-draft passes the same gate before the
 * candidate signs it. Without `specs` it THROWS.
 */
export async function quoteDraft(
    wallet: WalletClient,
    draft: CommitmentPayload,
    ctx: SellerSignCtx,
    specs: SpecSource,
    quote?: (draft: CommitmentPayload) => bigint | null,
    policy?: OfferPolicy,
    design: HydratedProcessDesign | null = null,
    readProfile?: MemberProfileReader,
): Promise<CommitmentPayload | null> {
    await gateSellerLeg(wallet, "quoteDraft", "the quote request", draft, validateDraft, specs, design, readProfile);
    const terms = draft.quoteRequest;
    if (!terms) {
        throw new Error("quoteDraft: payload carries no quote request — a race draft countersigns via counterSignDraft");
    }

    const unpriced = unpricedLineFields(draft.agreement, terms.pricedFields, specs);
    if (unpriced.length > 0) {
        throw new Error(`quoteDraft: the request leaves out the unit price of ${unpriced.length} priced line(s) (${unpricedNames(unpriced)}); a quote would move the payment and leave those lines at the drafted figure`);
    }

    if (!policy) return null;
    const economic = checkOfferPolicy(draft.commitment, policy);
    if (!economic.ok) return null;
    if (!checkDeadlineCap(draft.commitment, policy, ctx.chainNow).ok) return null;

    if (!quote) return null;
    const q = quote(draft);
    if (!withinCeiling(q, draft)) return null;

    const { commitment: quoted, agreement } = buildCounterDraft(draft, terms, q);
    assertAgreementSignable(agreement, quoted.checkoutHash, specs, quoted, design, "This quote");
    const sellerSig = await signCommitmentAs(wallet, ctx, quoted, "quoteDraft");
    return { commitment: quoted, agreement, sellerSig };
}

/** The counter-draft at price `q` — the ONE build shared by the candidate's
 *  quote and the buyer's reconstruction, so the two are equal by construction
 *  or the quote is dishonest. Only the priced fields, `payment`, the
 *  re-derived `runningTotal` (same upstream base), and
 *  `checkoutHash` move; salt, deadline, parties, token, processId are the
 *  draft's. Exported for human-driven quote surfaces (a person entering the
 *  figure IS the pricing function; the confirm gate replaces the autonomous
 *  floors, exactly as accept does). */
export function buildCounterDraft(
    draft: CommitmentPayload,
    terms: QuoteRequestTerms,
    q: bigint,
): { commitment: CommitmentPayload["commitment"]; agreement: Agreement } {
    const agreement = substitutePricedValue(draft.agreement, terms.pricedFields, q);
    return {
        commitment: { ...atFigure(draft.commitment, q), checkoutHash: computeCheckoutHash(agreement) },
        agreement,
    };
}

/**
 * Buyer-side verification of a quote — by RECONSTRUCTION, never diffing: the
 * buyer applies the same substitution to their OWN draft at the quoted figure
 * and requires the reply to match hash-for-hash (struct hash pins the
 * checkout hash, and the inline agreement must hash to it). The cap rule and
 * payment floor are checked against the BUYER's copy of the request — the
 * reply's echo of anything is never trusted. Then signature recovery to the
 * drafted candidate.
 */
export async function verifyQuoteReply(
    reply: CommitmentPayload,
    draft: CommitmentPayload,
    ctx: { chainId: number; core: Address },
): Promise<OfferCheck> {
    if (!reply.sellerSig) return { ok: false, reason: "quote carries no seller signature" };
    const terms = draft.quoteRequest;
    if (!terms) return { ok: false, reason: "the draft carries no quote request" };
    const q = reply.commitment.payment;
    if (typeof q !== "bigint") return { ok: false, reason: "the quoted figure is no bigint" };
    if (q < 1n) return { ok: false, reason: "quote is below the payment floor" };
    if (q > draft.commitment.payment) return { ok: false, reason: "quote exceeds the request's ceiling" };
    const expected = buildCounterDraft(draft, terms, q);
    if (hashCommitmentStruct(reply.commitment) !== hashCommitmentStruct(expected.commitment)) {
        return { ok: false, reason: "quote does not match the reconstruction — something beyond the price moved" };
    }
    if (!hexEqual(computeCheckoutHash(reply.agreement), expected.commitment.checkoutHash)) {
        return { ok: false, reason: "quote's inline agreement does not hash to its committed checkoutHash" };
    }
    // Recover against the buyer's OWN reconstruction of the quoted struct.
    return checkSellerSignature(expected.commitment, reply.sellerSig as Hex, draft.commitment.seller, ctx);
}

// ── THE race engine — one choreography, every surface ────────────────────────
//
// The dispatch race races over the CoordinationChannel interface, period: the
// same fan-out / verify / arrival-order accumulation / selection runs whether
// the candidates are autonomous agents (HTTP, A2A), wallet humans reached
// through a relay adapter, or in-process test doubles — and whether the caller
// is a batch script or an interactive checkout. Surface concerns stay with the
// caller: WINDOW duration (call `finish()` on a timer), buyer overrides
// (`finish(pick)`), and progressive UI (`onReply`). A second authored loop is
// the drift the channel-seam audit exists to prevent — extend this
// engine, never re-author it.

/** Per-candidate channel selection — the profile-keyed routing rule lives in
 *  the caller (declared service endpoint → HTTP/A2A; none → relay adapter);
 *  the engine only asks "which channel carries THIS draft?". */
export type ChannelFor = (draft: CommitmentPayload) => CoordinationChannel;

/** The closed race: verified replies in arrival order, and the winner. A
 *  reply to a draft sent in its public form is the candidate's unsigned
 *  answer, its agreement the one the buyer sent; the winner's reply is always countersigned, over the draft whole. */
export interface RaceOutcome {
    replies: RaceReply[];
    winner: RaceReply | null;
}

/** A live race. `finish` closes the asking NOW (explicit pick by candidate
 *  address, or cheapest verified — idempotent; late replies are ignored);
 *  `done` resolves with the outcome. The asking closes by itself once every
 *  candidate has completed (replied, declined, or errored). Where the drafts
 *  went out in their public form, the winner is confirmed after the asking
 *  closes: the buyer sends it the draft whole and awaits its countersignature,
 *  and `skip` gives up the confirmation now waiting and asks the next answer.
 *  `skip` does nothing at any other moment. */
export interface RaceRun {
    finish(pick?: Address): void;
    skip(): void;
    done: Promise<RaceOutcome>;
}

export interface StartRaceOptions {
    /** RFQ leg: verify replies by RECONSTRUCTION (`verifyQuoteReply`) instead
     *  of exact match — the drafts carry `quoteRequest` terms. */
    quote?: boolean;
    /** Progressive-surface hook: called once per VERIFIED reply, in arrival
     *  order (a UI marks the candidate answered; a script may ignore it). */
    onReply?: (reply: RaceReply) => void;
    /** Called when the buyer sends a winner the draft whole and waits for its
     *  countersignature (a race whose drafts went out in their public form).
     *  A surface times the wait here and calls `skip` when it runs out; called
     *  at once, from inside this hook, `skip` passes to the next answer and
     *  the draft whole is not sent. An error the hook throws is the surface's
     *  own: the confirmation goes on. */
    onConfirming?: (seller: Address) => void;
}

/** The race's context: the domain the countersignatures recover under, and
 *  the clause specs that say which clauses a candidate receives withheld. */
export interface RaceContext {
    chainId: number;
    core: Address;
    specs: SpecSource;
}

/** The verified entries ranked for confirmation: the buyer's pick alone when
 *  it names one, else every entry cheapest first, ties in arrival order. */
function rankForConfirmation(entries: readonly RaceReply[], pick: Address | undefined): RaceReply[] {
    if (pick) return entries.filter((e) => hexEqual(e.draft.commitment.seller, pick)).slice(0, 1);
    return cheapestFirst(entries);
}

/**
 * Start the race. Each candidate receives its draft in the form
 * `candidateForm` gives: whole when the draft withholds nothing, in its
 * public form otherwise. A whole draft's reply is verified as before (exact
 * match on the race leg, reconstruction on the quote leg); a public form's
 * reply is the candidate's unsigned answer (`verifyAvailabilityAnswer`).
 * Verified replies accumulate in arrival order, the selection tie-break; one
 * per candidate, and a well-formed but unverifiable reply burns that
 * candidate's entry. Unreachable or declining candidates complete silently.
 *
 * When the asking closes, the cheapest entry (or the buyer's pick) wins. A
 * countersigned entry wins as it stands. An answer is confirmed: the buyer
 * sends that candidate alone the draft whole over its channel, and takes its
 * countersignature when it verifies as a reply to that draft and, on the
 * quote leg, quotes no more than its answer did. A decline, a failure or a
 * `skip` passes to the next answer; the buyer's pick has no next. No message
 * to a candidate that is not confirmed carries a withheld clause's content.
 */
export function startRace(
    channelFor: ChannelFor,
    drafts: readonly CommitmentPayload[],
    ctx: RaceContext,
    opts: StartRaceOptions = {},
): RaceRun {
    const replies: RaceReply[] = [];
    let settledCount = 0;
    let asking = true;
    let skipWaiting: (() => void) | null = null;
    let resolveDone: (o: RaceOutcome) => void;
    const done = new Promise<RaceOutcome>((resolve) => { resolveDone = resolve; });

    const confirm = async (entry: RaceReply): Promise<CommitmentPayload | null> => {
        const whole = entry.draft;
        let gaveUp = false;
        const skipped = new Promise<null>((resolve) => { skipWaiting = () => { gaveUp = true; resolve(null); }; });
        try {
            opts.onConfirming?.(whole.commitment.seller);
        } catch {
            // The surface's hook failed; the buyer's confirmation does not.
        }
        try {
            if (gaveUp) return null;
            const reply = await Promise.race([channelFor(whole).sendOffer(whole.commitment.seller, whole), skipped]);
            if (!reply) return null;
            const check = opts.quote ? await verifyQuoteReply(reply, whole, ctx) : await verifyRaceReply(reply, whole, ctx);
            if (!check.ok) return null;
            if (opts.quote && reply.commitment.payment > entry.reply.commitment.payment) return null;
            return reply;
        } catch {
            return null;
        } finally {
            skipWaiting = null;
        }
    };

    const close = async (pick: Address | undefined) => {
        const answered = [...replies];
        for (const entry of rankForConfirmation(answered, pick)) {
            if (entry.reply.sellerSig) return resolveDone({ replies: answered, winner: entry });
            const reply = await confirm(entry);
            if (reply) return resolveDone({ replies: answered, winner: { draft: entry.draft, reply } });
        }
        resolveDone({ replies: answered, winner: null });
    };

    const finish = (pick?: Address): void => {
        if (!asking) return;
        asking = false;
        void close(pick);
    };

    const settle = () => {
        settledCount += 1;
        if (settledCount === drafts.length) finish();
    };

    for (const draft of drafts) {
        void (async () => {
            try {
                const sent = candidateForm(draft, ctx.specs);
                const reply = await channelFor(draft).sendOffer(draft.commitment.seller, sent);
                if (!asking || !reply) return;
                const check = sent !== draft
                    ? verifyAvailabilityAnswer(reply, sent, !!opts.quote)
                    : opts.quote
                        ? await verifyQuoteReply(reply, draft, ctx)
                        : await verifyRaceReply(reply, draft, ctx);
                if (!asking || !check.ok) return;
                const seller = draft.commitment.seller.toLowerCase();
                if (replies.some((r) => r.draft.commitment.seller.toLowerCase() === seller)) return;
                // The answer to a public form is checked by its commitment alone;
                // the agreement beside it is the buyer's own, never the candidate's.
                const entry = { draft, reply: sent !== draft ? { ...reply, agreement: sent.agreement } : reply };
                replies.push(entry);
                opts.onReply?.(entry);
            } catch {
                // Unreachable/refusing candidate — completes without a reply.
            } finally {
                settle();
            }
        })();
    }
    if (drafts.length === 0) finish();
    return { finish, skip: () => skipWaiting?.(), done };
}

/**
 * Send one quote request per candidate over the coordination channel, verify
 * every reply, and rank — cheapest verified quote first (`selectRaceWinner`;
 * the buyer may still pick any reply). A request that withholds a private
 * clause goes out in its public form and the winner is confirmed with the
 * request whole (`startRace`). Unreachable or declining candidates simply
 * drop out; an unverifiable quote is discarded, never surfaced. Losing quotes
 * need no cancellation — countersignatures expire inert at the struct
 * deadline. Batch wrapper over `startRace`.
 */
export async function requestQuotes(
    channel: CoordinationChannel,
    drafts: readonly CommitmentPayload[],
    ctx: RaceContext,
): Promise<RaceOutcome> {
    return startRace(() => channel, drafts, ctx, { quote: true }).done;
}

/**
 * Send one race draft per candidate over the coordination channel, verify
 * every reply, and rank — cheapest posted-price candidate first
 * (`selectRaceWinner`). The RACE sibling of `requestQuotes`: same fan-out,
 * exact-match verification instead of reconstruction (the draft already
 * carries the candidate's price). A draft that withholds a private clause
 * goes out in its public form and the winner is confirmed with the draft
 * whole (`startRace`). Unreachable, declining, or unverifiable candidates
 * drop out silently. Batch wrapper over `startRace`.
 */
export async function requestCounterSignatures(
    channel: CoordinationChannel,
    drafts: readonly CommitmentPayload[],
    ctx: RaceContext,
): Promise<RaceOutcome> {
    return startRace(() => channel, drafts, ctx).done;
}
/** The one read a mounted handler needs of the chain: its latest block's
 *  timestamp (`readChainTimestamp`). A viem `PublicClient` fits. */
export type ChainClock = Parameters<typeof readChainTimestamp>[0];

/** The signing context with the chain's now read through `chainClient` at
 *  this payload, the now the policy's deadline cap is measured from. */
async function withChainNow(ctx: SellerSignCtx, chainClient: ChainClock): Promise<SellerSignCtx> {
    return { ...ctx, chainNow: await readChainTimestamp(chainClient) };
}

/** What both mountable draft handlers take beside their own business gate. */
export interface DraftHandlerOpts {
    policy: OfferPolicy;
    /** The clause-spec source for the merkle-leaf seam, required — see `counterSignDraft`. */
    specs: SpecSource;
    /** Reads the design a draft's agreement names — see `makeSellerOfferHandler`. */
    readDesign?: (provenance: AgreementProvenance) => Promise<HydratedProcessDesign | null>;
    /** Reads the candidate's OWN member profile at acceptance time — see
     *  `makeSellerOfferHandler`. OMIT it and every draft is refused. */
    readProfile?: MemberProfileReader;
    /** Reads the chain's clock at each draft, the now the policy's deadline
     *  cap is measured from — see `withChainNow`. Required: a handler with
     *  no clock would decline every draft. */
    chainClient: ChainClock;
}

/** The one responder under both: a draft that withholds a clause is answered
 *  unsigned (`answerPublicDraft`), a whole one is signed by `sign`. */
function draftHandler(
    wallet: WalletClient,
    ctx: SellerSignCtx,
    opts: DraftHandlerOpts,
    gate: Parameters<typeof answerPublicDraft>[4],
    sign: (offer: CommitmentPayload, signCtx: SellerSignCtx, design: HydratedProcessDesign | null) => Promise<CommitmentPayload | null>,
): (offer: CommitmentPayload) => Promise<CommitmentPayload | null> {
    return async (offer) => {
        const signCtx = await withChainNow(ctx, opts.chainClient);
        const design = await readOfferDesign(offer, opts.readDesign);
        return withholdsContent(offer.agreement)
            ? answerPublicDraft(wallet, offer, signCtx, opts.specs, gate, opts.policy, design, opts.readProfile)
            : sign(offer, signCtx, design);
    };
}

/**
 * A mountable candidate-side responder for the RACE leg — wraps
 * `counterSignDraft` with the two operator floors (economic policy +
 * refuse-all accept). Register it on a coordination channel to answer inbound
 * race drafts. NOTE: like every leg-specific responder it THROWS on a payload
 * that is not its leg's (tamper protection — a quote request or a buyer-signed
 * offer is refused, never silently mis-handled); a wallet serving several legs
 * on one address composes a dispatcher on payload shape — `buyerSig` present →
 * `makeSellerOfferHandler`, `quoteRequest` present → `makeSellerQuoteHandler`,
 * else this. A draft in its public form (a clause withheld) is answered
 * unsigned (`answerPublicDraft`); a whole draft is countersigned.
 */
export function makeSellerRaceHandler(
    wallet: WalletClient,
    ctx: SellerSignCtx,
    opts: DraftHandlerOpts & { accept: (draft: CommitmentPayload) => boolean },
): (offer: CommitmentPayload) => Promise<CommitmentPayload | null> {
    return draftHandler(wallet, ctx, opts, { accept: opts.accept }, (offer, signCtx, design) =>
        counterSignDraft(wallet, offer, signCtx, opts.specs, opts.accept, opts.policy, design, opts.readProfile));
}

/**
 * A mountable seller-side responder for the quote leg — the sibling of
 * `makeSellerOfferHandler`, wrapping `quoteDraft` with the operator's pricing
 * function + economic floor. Register it on a coordination channel to answer
 * inbound quote requests; both floors stay opt-in. A request in its public
 * form (a clause withheld) is answered unsigned (`answerPublicDraft`); a
 * whole request is quoted and countersigned.
 */
export function makeSellerQuoteHandler(
    wallet: WalletClient,
    ctx: SellerSignCtx,
    opts: DraftHandlerOpts & { quote: (draft: CommitmentPayload) => bigint | null },
): (offer: CommitmentPayload) => Promise<CommitmentPayload | null> {
    return draftHandler(wallet, ctx, opts, { quote: opts.quote }, (offer, signCtx, design) =>
        quoteDraft(wallet, offer, signCtx, opts.specs, opts.quote, opts.policy, design, opts.readProfile));
}
