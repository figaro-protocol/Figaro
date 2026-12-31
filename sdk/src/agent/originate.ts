/**
 * @figaro-protocol/sdk/agent — Process design instantiation + origination handshake
 *
 * Turns a DISCOVERED process design (its document, hydrated off-SDK from the
 * registry's contentURI) into a signable root order, and drives the two-party
 * offer/accept that originates the process. The buyer builds and signs its half;
 * the seller VALIDATES the terms and counter-signs; the buyer submits via
 * `executeAction("initiate-process", …)`.
 *
 * Scope: the ROOT order (a two-party bonded process — the minimal real
 * origination). Multi-order DAG instantiation (sub-orders bonded against
 * cumulative value through its own link) is the documented extension; the frontend's
 * `processDesignCheckout` is the reference for that walk.
 *
 * The SDK names no clause: instantiation reads the process design's clause bag
 * verbatim and merges the buyer's per-clause overrides keyed by the clause keys
 * the buyer composed. The payment and the token are the commitment's own
 * fields; no clause carries them.
 */

import { hexEqual, errorMessage } from "../types.js";
import { maxUint256, type Account, type WalletClient, type PublicClient } from "viem";
import { buildCommitment, buildDomain, hashCommitmentStruct, verifyCommitmentSignature, readChainTimestamp, isNewProcessId, ZERO_PROCESS_ID, commitmentTypedData, orderToCommitment, type CommitmentParams } from "../commitments.js";
import { computeCheckoutHash, type Agreement, type AgreementProvenance } from "../agreement.js";
import { assertAgreementSignable, assertPublicFormAnswerable, withClauseBlinding, withPrivateFieldTree, type SpecSource } from "../projection.js";
import { ERC20_ABI } from "../abis.js";
import { contractRefusal } from "../contractRefusal.js";
import { type TxResult } from "./autonomous.js";
import { commitWithOrderFee } from "../orderFee.js";
import type { Hex, Address, Commitment, FigaroAddresses } from "../types.js";
import type { CommitmentPayload, CoordinationChannel, OfferHandler } from "./coordination.js";
import { assertClauseKeysAtOneLevel, foldedOrderClauses, processDesignHashOf, rootAgreementOf } from "../process.js";
import type { ProcessDesign, HydratedProcessDesign, ProcessDesignAgreement } from "../process.js";
import { reconstructOrdersFromProcessDesign, agreementFromClauses, mergeOverrides, fillWalkProvenance, fillWalkTopology } from "../reconstructOrders.js";
import { calculateBonds, calculateRootApproval } from "../bonds.js";
import { checkSellerBindsProcessDesign, type MemberProfileReader } from "../memberProfile.js";
import {
    checkAgreementPresentations,
    makePresentationAttachments,
    type AgreementPresentationOutcome,
    type PresentationMaker,
} from "../presentation.js";

// ── Process design (the pinned document, hydrated off-SDK) ─────────────────
// The shapes' single home is ../process.js; re-exported here so the /agent
// subpath keeps offering them alongside instantiate/originate.

export type { ProcessDesign, HydratedProcessDesign, ProcessDesignAgreement };

// The root entry is `rootAgreementOf`'s (../process.ts): the first entry
// that follows nothing. A design in which every entry names a parent states
// no order that opens the process; it is refused there, and the
// instantiation below never signs a topology the design did not state.
//

export interface InstantiateParams {
    buyer: Address;
    seller: Address;
    /** Per-clause field overrides merged onto the process design's clause data — the
     *  buyer supplies its terms (typically the line-items clause's
     *  `{ lineItems }`). Keyed by clause key; the SDK names none. */
    overrides?: Record<string, Record<string, unknown>>;
}

/**
 * Instantiate a hydrated process design's ROOT agreement into a signable
 * Agreement. Merges the buyer's overrides onto the agreement's clause bag
 * (its registered agreement's clauses and its own fills); the resulting
 * merkle root becomes the commitment's `checkoutHash`. Refuses a design with
 * a clause key at two levels (`foldedOrderClauses`), as every buyer path that
 * instantiates through here then does.
 */
export function instantiateRootAgreement(hydrated: HydratedProcessDesign, params: InstantiateParams): Agreement {
    const { processDesign } = hydrated;
    if (processDesign.agreements.length === 0) throw new Error("process design has no agreements to instantiate");
    // A root follows no other entry, so it signs the empty topology. A design
    // whose every entry follows another has none; signing `[]` for an entry
    // whose design names its predecessors would commit a topology the design
    // never stated, so it is refused.
    const root = rootAgreementOf(processDesign);

    // The walk's own fold (`foldedOrderClauses`): without it the design's pin
    // would escape the sign gate.
    const merged = mergeOverrides(foldedOrderClauses(hydrated, root), params.overrides);
    // The one clause-bag → Agreement builder (root and multi-order alike)
    // lives with the process design walk: ../reconstructOrders.js. The agreement
    // names the registered agreement and the design it instantiates in its
    // provenance leaf, and the root's empty topology in its topology leaf,
    // the same fills the walk performs on every order.
    return fillWalkTopology(
        fillWalkProvenance(
            agreementFromClauses(merged, params.buyer, params.seller),
            { agreementHash: root.agreementHash, processDesignHash: processDesignHashOf(processDesign) },
            root.id ?? "root",
        ),
        [],
        root.id ?? "root",
    );
}

/**
 * The buyer's agreement with the blinding value of each private clause drawn
 * by the buyer (`withClauseBlinding`), and each private clause's entry then
 * hashed as a field tree (`withPrivateFieldTree`). The draw is always fresh:
 * a value the instantiated data carries, whether the design's clause data
 * or the buyer's own overrides put it there, is drawn over, so no two
 * agreements built from the same input share a seed. The buyer is the party
 * that collects this data, so the draw happens here, once, before the
 * `checkoutHash` is computed; `instantiateRootAgreement` stays a pure
 * builder, and a draft already drawn (a quote request, a counter-draft) is
 * carried on as it is, never filled again. A clause whose content is
 * withheld is left as it is.
 */
export function withAgreementBlinding(agreement: Agreement, specs: SpecSource): Agreement {
    return {
        ...agreement,
        clauses: agreement.clauses.map((entry) =>
            entry.data === undefined ? entry : withPrivateFieldTree(specs, {
                ...entry,
                data: withClauseBlinding(specs, entry.clause, entry.data),
            })),
    };
}

/** The root agreement of a design with its blinding values drawn: what a
 *  buyer's offer and quote request are built over. */
export function blindedRootAgreement(
    processDesign: HydratedProcessDesign,
    params: InstantiateParams,
    specs: SpecSource,
): Agreement {
    return withAgreementBlinding(instantiateRootAgreement(processDesign, params), specs);
}

/** The commitment of a root order: no process id yet, and a cumulative value
 *  that is its own payment. */
export function buildRootCommitment(
    params: Omit<CommitmentParams, "processId" | "runningTotal">,
    domain: ReturnType<typeof buildDomain>,
) {
    return buildCommitment({ ...params, processId: ZERO_PROCESS_ID, runningTotal: params.payment }, domain);
}

// ── Buyer side: build + sign the offer ────────────────────────────────────────

export interface BuildOfferParams extends Omit<InstantiateParams, "buyer">, OfferBuyer {
    /** The discovered process design, each agreement's registered agreement
     *  hydrated beside it. */
    processDesign: HydratedProcessDesign;
    token: Address;
    /** The root order's payment (== the process's opening cumulative value). */
    payment: bigint;
    chainId: number;
    core: Address;
    salt?: bigint;
    /** CHAIN-time deadline (readChainTimestamp) — never the machine clock. */
    deadline: bigint;
    /** The clause-spec source for the merkle-leaf seam (`assertAgreementSignable`,
     *  sdk/README.md § "Projection: from Composed Clauses to the Hashed
     *  Agreement"): the buyer refuses to
     *  sign an agreement whose terms contradict the commitment struct. Required:
     *  no signature leaves the SDK without the clause, term and designer checks. */
    specs: SpecSource;
}

/**
 * Buyer builds the root commitment from a discovered process design and signs its half.
 * `wallet.account` is the buyer. Returns the offer envelope (buyerSig filled)
 * ready to send over a `CoordinationChannel`. The merkle-leaf sign gate runs
 * before the signature — the buyer-side half of the check `validateOffer` runs
 * for the seller.
 */
export async function buildBuyerOffer(wallet: WalletClient, params: BuildOfferParams): Promise<CommitmentPayload> {
    const account = requireAccount(wallet, "buildBuyerOffer");
    const buyer = signingBuyer(account.address, params.buyer);
    const specs = requireSpecs(params.specs, "buildBuyerOffer");
    const agreement = blindedRootAgreement(params.processDesign, {
        buyer, seller: params.seller, overrides: params.overrides,
    }, specs);
    const checkoutHash = computeCheckoutHash(agreement);
    const domain = buildDomain(params.chainId, params.core);
    const { commitment, typedData } = buildRootCommitment({
        buyer, seller: params.seller, token: params.token, payment: params.payment,
        checkoutHash, salt: params.salt, commitDeadline: params.deadline,
    }, domain);
    assertAgreementSignable(agreement, checkoutHash, specs, commitment, params.processDesign, "This offer");
    const buyerSig = await wallet.signTypedData({ account, ...typedData });
    return { commitment, agreement, buyerSig };
}

// ── Seller side: validate + counter-sign ──────────────────────────────────────

export interface OfferCheck { ok: boolean; reason?: string }

/**
 * The operator's economic floor for an inbound offer — the counterpart to the
 * `accept` refuse-all floor, for the offer's *economic fields* rather than its
 * business fit. A seller counter-signing bonds 2× the offer's
 * `runningTotal` in the offer's `token`, so a hostile offer can
 * carry an absurd magnitude or an unexpected token; this policy bounds both.
 * Everything here is OPERATOR-SUPPLIED — the allowlist is the operator's own set
 * of tokens, never a bundled token list. Passing a policy is opt-IN: with
 * none, the seller-facing seam DECLINES (see `counterSignOffer`), mirroring the
 * `accept` floor's unspecified case.
 */
export interface OfferPolicy {
    /** Require the offer to be a well-formed ROOT order: `processId` zero AND
     *  `runningTotal == payment` (a root order's cumulative value IS
     *  its payment; the root signs processId=0 and the chain derives the real
     *  id). OMIT (or false) for a seller that serves sub-orders in a chain, where
     *  `processId` is the root's derived id and cumulative value exceeds payment. */
    requireRootShape?: boolean;
    /** The operator's token allowlist — the offer's `token` must be one of
     *  these (case-insensitive). REQUIRED when a policy is supplied: an empty or
     *  absent allowlist vouches for no token, so the offer is rejected. */
    tokenAllowlist?: Address[];
    /** The operator's magnitude cap — neither `payment` nor
     *  `runningTotal` may exceed it. REQUIRED when a policy is
     *  supplied: an absent cap leaves magnitude unbounded, so the offer is
     *  rejected. */
    maxValue?: bigint;
    /** The latest deadline the seller counter-signs, in seconds past the
     *  CHAIN's now (`block.timestamp`): a counter-signed commitment can be
     *  committed, bonding the seller, at any time until its deadline, and the
     *  buyer chose the deadline. OMIT it and `DEFAULT_MAX_DEADLINE_SECONDS`
     *  applies. Checked at the counter-sign seams (`checkDeadlineCap`), which
     *  take the chain's now as `ctx.chainNow`. */
    maxDeadlineSeconds?: bigint;
}

/** The deadline cap an `OfferPolicy` that names none applies: two hours past
 *  the chain's now, twice the buyer's default one-hour deadline
 *  (`computeDeadline`), so a default offer clears it with the round trip and
 *  a lagging node to spare. */
export const DEFAULT_MAX_DEADLINE_SECONDS = 7_200n;

/** The signing context of the seller legs: the EIP-712 domain, and the chain's
 *  `block.timestamp` (`readChainTimestamp`) the deadline cap is measured from. */
export interface SellerSignCtx {
    chainId: number;
    core: Address;
    /** The chain's now; absent, every payload under a policy is declined. */
    chainNow?: bigint;
}

/**
 * Structural validation a seller MUST run before counter-signing — the
 * anti-tamper gate, plus (when an `OfferPolicy` is supplied) the operator's
 * economic floor. Verifies the offer is well-formed and internally consistent:
 * buyer signature present, named seller is me, the agreement hashes to the
 * committed `checkoutHash` (the buyer cannot sign one agreement and pin
 * another), and the agreement's parties match the commitment. Cryptographic
 * verification of the buyer signature is done in `counterSignOffer` (async).
 *
 * With `specs` supplied, ALSO runs the merkle-leaf seam
 * (`assertAgreementSignable` — sdk/README.md § "Projection: from Composed
 * Clauses to the Hashed Agreement"): every clause conforms to its clause spec, and any composed
 * denomination pin equals the token the seller is about to bond against —
 * the commitment struct's `token` field. This is off-chain validation run on the
 * SELLER's side of the handshake (the buyer-side builders —
 * `buildBuyerOffer`, `buildChainOffers` — run the same gate when given
 * `specs`); `checkOfferPolicy`'s token check alone only bounds the
 * STRUCT field against an allowlist and cannot see a leaf that disagrees with
 * it. WITHOUT `specs`, this check is skipped — a bare integration with no
 * `SpecSource` gets no leaf/struct check here (structural + policy checks
 * still run).
 *
 * ALWAYS checks that the seller has bound the process design the offer instantiates
 * (`checkSellerBindsProcessDesign`): the agreement's provenance leaf names it, and
 * `readProfile` reads the seller's OWN profile (MembersRegistry → metadataURI
 * → IPFS) at acceptance time. An offer with no provenance leaf, no reader, an
 * unreadable profile, or a process design the profile does not bind is refused.
 *
 * With a `policy`, ALSO checks the economic fields the seller bonds against:
 * root-shape, the token allowlist, and the magnitude cap. WITHOUT a `policy`,
 * only the structural, bound-process-design (+ merkle-leaf, when `specs` is given)
 * checks run — the seller-facing seam (`counterSignOffer`) treats an absent
 * policy as a DECLINE, so a bare integration never vouches for economic fields
 * it has not been told to bound.
 */
export async function validateOffer(
    offer: CommitmentPayload,
    expectedSeller: Address,
    policy?: OfferPolicy,
    specs?: SpecSource,
    design: HydratedProcessDesign | null = null,
    readProfile?: MemberProfileReader,
): Promise<OfferCheck> {
    if (!offer.buyerSig) return { ok: false, reason: "offer is missing the buyer signature" };
    return checkPayloadTerms(offer, expectedSeller, "offer", policy, specs, design, readProfile);
}

/**
 * The term check a payload passes on the offer leg (`validateOffer`) and on the
 * race draft leg (`validateDraft`): it names me as seller, its agreement hashes to
 * the committed `checkoutHash`, the agreement's parties match the commitment, the
 * seller has bound the process design the agreement instantiates, the merkle-leaf seam
 * holds when `specs` is given, and the economic floor holds when `policy` is
 * given. `noun` ("offer" or "draft") names the payload in the refusal. The
 * signature checks differ by leg and stay with each caller. `form` "public"
 * is a draft in its public form, which a candidate answers unsigned: the
 * spec check is then `assertPublicFormAnswerable`, which reads every clause
 * the draft carries whole and never stands in for the sign gate.
 */
export async function checkPayloadTerms(
    payload: CommitmentPayload,
    expectedSeller: Address,
    noun: "offer" | "draft",
    policy?: OfferPolicy,
    specs?: SpecSource,
    design: HydratedProcessDesign | null = null,
    readProfile?: MemberProfileReader,
    form: "whole" | "public" = "whole",
): Promise<OfferCheck> {
    const c = payload.commitment;
    if (!hexEqual(c.seller, expectedSeller)) return { ok: false, reason: `${noun} names a different seller` };
    let agreementHash: Hex;
    try {
        agreementHash = computeCheckoutHash(payload.agreement);
    } catch (cause) {
        // A received agreement is JSON another party wrote: a part that is
        // present and unreadable (`provenance: null`) has no leaf to hash.
        return { ok: false, reason: `agreement cannot be hashed: ${errorMessage(cause)}` };
    }
    if (!hexEqual(c.checkoutHash, agreementHash)) {
        return { ok: false, reason: "agreement does not hash to the committed checkoutHash" };
    }
    if (!hexEqual(payload.agreement.buyer, c.buyer)
        || !hexEqual(payload.agreement.seller, c.seller)) {
        return { ok: false, reason: "agreement parties do not match the commitment" };
    }
    const bound = await checkSellerBindsProcessDesign(payload.agreement, c.seller, readProfile);
    if (!bound.ok) return bound;
    if (specs) {
        try {
            // A caller's `readDesign` may build its design by hand, never through a hydration.
            if (design) assertClauseKeysAtOneLevel(design);
            if (form === "whole") assertAgreementSignable(payload.agreement, c.checkoutHash, specs, c, design, `This ${noun}`);
            else assertPublicFormAnswerable(payload.agreement, c.checkoutHash, specs, c, design, `This ${noun}`);
        } catch (cause) {
            return { ok: false, reason: errorMessage(cause) };
        }
    }
    if (policy) {
        const economic = checkOfferPolicy(c, policy);
        if (!economic.ok) return economic;
    }
    return { ok: true };
}

/** The seller's EIP-712 signature over a commitment: the one signing call the
 *  counter-sign seams (`counterSignOffer`, `counterSignDraft`, `quoteDraft`)
 *  share. `who` names the caller in the refusal of a wallet with no account. */
export async function signCommitmentAs(
    wallet: WalletClient,
    ctx: { chainId: number; core: Address },
    commitment: Commitment,
    who: string,
): Promise<Hex> {
    const account = requireAccount(wallet, who);
    // The typed fields alone: a payload's commitment keeps whatever else the counterparty put there.
    return wallet.signTypedData({ account, ...commitmentTypedData(buildDomain(ctx.chainId, ctx.core), orderToCommitment(commitment)) });
}

/** The wallet's own account. A wallet with none is refused; `who` names the refusing path. */
function requireAccount(wallet: WalletClient, who: string): Account {
    if (!wallet.account) throw new Error(`${who}: wallet has no account`);
    return wallet.account;
}

/** The spec floor every signing path shares: no signature leaves the SDK without the clause,
 *  term and designer checks, so a caller that brings no `SpecSource` is refused, never signed
 *  for ungated. `who` names the refusing path. */
export function requireSpecs(specs: SpecSource | undefined, who: string): SpecSource {
    if (!specs) throw new Error(`${who}: refusing to sign without the clause specs (a SpecSource) — every signature passes the clause, term and designer checks first`);
    return specs;
}

/** The head every seller leg (`counterSignOffer`, `counterSignDraft`, `quoteDraft`) shares:
 *  the wallet's account is the seller, and the term check run against it must pass or the
 *  leg THROWS, naming itself (`who`) and what it refused (`what`). Returns the seller. */
export async function gateSeller(
    wallet: WalletClient,
    who: string,
    what: string,
    check: (seller: Address) => Promise<OfferCheck>,
): Promise<Address> {
    const account = requireAccount(wallet, who);
    const checked = await check(account.address);
    if (!checked.ok) throw new Error(`${who}: refusing ${what} — ${checked.reason}`);
    return account.address;
}

/** The tail every seller leg with a boolean accept (`counterSignOffer`, `counterSignDraft`) shares:
 *  the two opt-in floors a clean payload must still pass, then the seller's signature. The
 *  ECONOMIC floor (no `policy`, economic fields outside it, or a deadline past its cap from
 *  `ctx.chainNow`, declines) and the REFUSE-ALL
 *  floor (no `accept`, or an `accept` that says no, declines) each DECLINE with `null`;
 *  autonomy is never the default. */
export async function countersignUnderFloors(
    wallet: WalletClient,
    payload: CommitmentPayload,
    ctx: SellerSignCtx,
    policy: OfferPolicy | undefined,
    accept: ((payload: CommitmentPayload) => boolean) | undefined,
    who: string,
): Promise<CommitmentPayload | null> {
    if (!withinOfferPolicy(payload.commitment, policy, ctx.chainNow)) return null;
    if (!accept || !accept(payload)) return null;
    return { ...payload, sellerSig: await signCommitmentAs(wallet, ctx, payload.commitment, who) };
}

/** A seller signature over `commitment` recovers to `seller`: the last step of every
 *  buyer-side reply check (`verifyRaceReply`, `verifyQuoteReply`). */
export async function checkSellerSignature(
    commitment: Commitment,
    sellerSig: Hex,
    seller: Address,
    ctx: { chainId: number; core: Address },
): Promise<OfferCheck> {
    const valid = await verifyCommitmentSignature(commitment, sellerSig, seller, ctx);
    return valid ? { ok: true } : { ok: false, reason: "seller signature does not recover to the drafted candidate" };
}

/** The economic floor, applied once the offer is structurally sound. Each check
 *  is safe-by-default: an opted-in policy that omits the allowlist or the cap
 *  rejects rather than waving the offer through. Exported for the dispatch
 *  race's draft validator, which applies the same floor to an UNSIGNED draft
 *  (`validateOffer` itself requires a buyer signature, which a draft lacks by
 *  definition); the counter-sign seams apply it on its own once the full gate
 *  has passed. */
/** True when a policy is set and the commitment passes both its economic
 *  bounds and its deadline cap. No policy declines. */
export function withinOfferPolicy(c: Commitment, policy: OfferPolicy | undefined, chainNow: bigint | undefined): policy is OfferPolicy {
    return !!policy && checkOfferPolicy(c, policy).ok && checkDeadlineCap(c, policy, chainNow).ok;
}

export function checkOfferPolicy(c: Commitment, policy: OfferPolicy): OfferCheck {
    if (policy.requireRootShape
        && !(isNewProcessId(c.processId) && c.runningTotal === c.payment)) {
        return { ok: false, reason: "offer is not a well-formed root order (processId 0 and runningTotal == payment)" };
    }
    if (!policy.tokenAllowlist || policy.tokenAllowlist.length === 0) {
        return { ok: false, reason: "offer policy supplies no token allowlist — no token is vouched for" };
    }
    if (!policy.tokenAllowlist.some((a) => hexEqual(a, c.token))) {
        return { ok: false, reason: `offer token ${c.token} is not in the policy allowlist` };
    }
    if (policy.maxValue === undefined) {
        return { ok: false, reason: "offer policy supplies no magnitude cap — magnitude is unbounded" };
    }
    if (c.payment > policy.maxValue || c.runningTotal > policy.maxValue) {
        return { ok: false, reason: `offer magnitude (payment ${c.payment}, runningTotal ${c.runningTotal}) exceeds the policy cap ${policy.maxValue}` };
    }
    return { ok: true };
}

/** The deadline floor, applied at every counter-sign seam: the commitment's
 *  `deadline` is at most the policy's `maxDeadlineSeconds` (or
 *  `DEFAULT_MAX_DEADLINE_SECONDS`) past `chainNow`, the chain's
 *  `block.timestamp`. With no `chainNow` the deadline has nothing to be
 *  bounded against, so the check refuses. */
export function checkDeadlineCap(c: Commitment, policy: OfferPolicy, chainNow: bigint | undefined): OfferCheck {
    if (chainNow === undefined) {
        return { ok: false, reason: "no chain time given — the offer's deadline cannot be bounded" };
    }
    const cap = policy.maxDeadlineSeconds ?? DEFAULT_MAX_DEADLINE_SECONDS;
    if (c.commitDeadline > chainNow + cap) {
        return { ok: false, reason: `offer deadline ${c.commitDeadline} exceeds the policy's ${cap}-second cap past the chain's now ${chainNow}` };
    }
    return { ok: true };
}

/**
 * Seller validates an inbound offer and counter-signs, or declines. `wallet` is
 * the seller. An offer that fails `validateOffer` (tampered, malformed, under
 * a process design the seller's profile — read through `readProfile` — does not
 * bind, or with no provenance leaf), or whose buyer signature does not recover
 * to the named buyer, THROWS — the seller never counter-signs it.
 *
 * TWO FLOORS, both operator-supplied, both opt-IN (autonomy is never the
 * default), both DECLINE (`null`) rather than throw — a throw is reserved for a
 * tampered/forged offer:
 *   - REFUSE-ALL FLOOR (maintainer ruling): `accept` is the business
 *     gate. A clean offer counter-signs ONLY when an explicit `accept` returns
 *     true; omit it (or return false) and the offer is declined.
 *   - ECONOMIC FLOOR: `policy` bounds the economic fields the seller bonds
 *     against (root-shape, token allowlist, magnitude cap) and the deadline
 *     until which the buyer can commit it (`checkDeadlineCap`, measured from
 *     `ctx.chainNow`; absent, the offer is declined). Counter-signing
 *     bonds the seller against attacker-chosen `runningTotal` /
 *     `token`, so with NO policy the offer is declined — a bare integration
 *     never silently vouches for unbounded magnitudes or an unexpected token.
 *
 * SPEC FLOOR: `specs` is required. The anti-tamper gate runs the merkle-leaf
 * seam (`validateOffer`'s `assertAgreementSignable` check): an offer whose
 * clause breaks its spec, or whose denomination pin disagrees with the
 * commitment's `token`, THROWS here too, before any signature — the same
 * treatment as every other structural tamper. Without `specs` it THROWS.
 */
export async function counterSignOffer(
    wallet: WalletClient,
    offer: CommitmentPayload,
    ctx: SellerSignCtx,
    specs: SpecSource,
    accept?: (offer: CommitmentPayload) => boolean,
    policy?: OfferPolicy,
    design: HydratedProcessDesign | null = null,
    readProfile?: MemberProfileReader,
): Promise<CommitmentPayload | null> {
    // The gate: no specs, a malformed or tampered offer, or one under a
    // process design the seller has not bound, THROWS.
    await gateSellerLeg(wallet, "counterSignOffer", "the offer", offer, validateOffer, specs, design, readProfile);

    const buyerSigValid = await verifyCommitmentSignature(
        offer.commitment, offer.buyerSig as Hex, offer.commitment.buyer, ctx,
    );
    if (!buyerSigValid) throw new Error("counterSignOffer: buyer signature does not recover to the named buyer");

    // Both floors (economic, refuse-all): either one declining declines.
    return countersignUnderFloors(wallet, offer, ctx, policy, accept, "counterSignOffer");
}

/** The term check a seller leg runs on its inbound payload (`validateOffer`, `validateDraft`). */
type PayloadTermCheck = (
    payload: CommitmentPayload,
    expectedSeller: Address,
    policy: OfferPolicy | undefined,
    specs: SpecSource,
    design: HydratedProcessDesign | null,
    readProfile: MemberProfileReader | undefined,
) => Promise<OfferCheck>;

/** The gate every seller leg opens with: the spec floor (`requireSpecs`), then `gateSeller`
 *  over `check` run on `payload` with no policy (each leg applies its economic floor after).
 *  THROWS naming the leg (`who`) and what it refused (`what`). Returns the seller. */
export async function gateSellerLeg(
    wallet: WalletClient,
    who: string,
    what: string,
    payload: CommitmentPayload,
    check: PayloadTermCheck,
    specs: SpecSource,
    design: HydratedProcessDesign | null,
    readProfile: MemberProfileReader | undefined,
): Promise<Address> {
    const gateSpecs = requireSpecs(specs, who);
    return gateSeller(wallet, who, what, (seller) => check(payload, seller, undefined, gateSpecs, design, readProfile));
}

/**
 * Buyer-side verification of a countersigned reply — from a race candidate or
 * from the seller an offer went to. The reply's
 * commitment must be EXACTLY the struct the buyer drafted for that candidate
 * (struct-hash equality — a candidate cannot return a doctored payment or
 * terms; the signature would still recover, so equality is checked first), and
 * the seller signature must recover to the drafted candidate.
 */
export async function verifyRaceReply(
    reply: CommitmentPayload,
    draft: CommitmentPayload,
    ctx: { chainId: number; core: Address },
): Promise<OfferCheck> {
    if (!reply.sellerSig) return { ok: false, reason: "reply carries no seller signature" };
    if (hashCommitmentStruct(reply.commitment) !== hashCommitmentStruct(draft.commitment)) {
        return { ok: false, reason: "reply commitment does not match the drafted struct" };
    }
    // Verify against the buyer's OWN drafted struct (never the reply's echoed
    // fields), recovering to the drafted candidate seller.
    return checkSellerSignature(draft.commitment, reply.sellerSig as Hex, draft.commitment.seller, ctx);
}

/** The fully-signed commitment from a completed handshake — the input an
 *  `initiate-process` execution needs. Throws if either signature is missing. */
export function offerToExecutionInputs(offer: CommitmentPayload): { commitment: Commitment; buyerSig: Hex; sellerSig: Hex } {
    if (!offer.buyerSig || !offer.sellerSig) throw new Error("offer is not fully signed (need both buyer and seller signatures)");
    return { commitment: offer.commitment, buyerSig: offer.buyerSig, sellerSig: offer.sellerSig };
}

// ── Bond approval ─────────────────────────────────────────────────────────────

/** Wait for `hash` to be mined and throw when it reverted: a transaction that
 *  was mined did not thereby do what it was sent to do. A wallet may put
 *  another transaction in its place, and the receipt is then that one's. The
 *  same call at another gas price ("repriced") counts; a cancellation, or any
 *  other transaction, does not. Returns the hash the chain holds. */
async function mined(publicClient: PublicClient, hash: Hex, what: string): Promise<Hex> {
    const replacements: { reason: string; hash: Hex }[] = [];
    const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        onReplaced: ({ reason, transaction }) => { replacements.push({ reason, hash: transaction.hash }); },
    });
    const [replacement] = replacements;
    if (replacement && replacement.reason !== "repriced") {
        throw new Error(`${what} was not mined: the wallet put another transaction in its place (${replacement.reason}: transaction ${hash} by ${replacement.hash})`);
    }
    const minedHash = replacement?.hash ?? hash;
    if (receipt.status !== "success") throw new Error(`${what} reverted on the chain (transaction ${minedHash})`);
    return minedHash;
}

/** The approvals now running or waiting, by wallet, token and spender. */
const approvalsInTurn = new Map<string, Promise<void>>();

/** Raise by `amount` what `core` may pull of the wallet's `token`: a party's
 *  bond. ADDITIVE: a seller on several nodes of one chain approves each bond
 *  in turn (all handshakes precede any commit), and plain `approve()`
 *  OVERWRITES, so only the last node's allowance would survive. This reads the
 *  standing allowance and approves the sum (over-approval is harmless).
 *
 *  One wallet's approvals of one token run one after another: two that read
 *  the same standing allowance would each approve its own sum, and the second
 *  would replace the first. The receipt is awaited and must report success,
 *  so the allowance is on the chain before the counterparty's `commit`. */
async function approveBond(wallet: WalletClient, publicClient: PublicClient, core: Address, token: Address, amount: bigint): Promise<void> {
    const account = requireAccount(wallet, "approveBond");
    const key = `${account.address}:${token}:${core}`.toLowerCase();
    const before = approvalsInTurn.get(key) ?? Promise.resolve();
    // An earlier approval that failed is its own caller's error, not this one's.
    const turn = before.catch(() => undefined).then(() => raiseAllowance(wallet, publicClient, account, core, token, amount));
    approvalsInTurn.set(key, turn);
    try {
        await turn;
    } finally {
        if (approvalsInTurn.get(key) === turn) approvalsInTurn.delete(key);
    }
}

/** One approval of `approveBond`, alone on its wallet, token and spender. */
async function raiseAllowance(
    wallet: WalletClient, publicClient: PublicClient, account: NonNullable<WalletClient["account"]>,
    core: Address, token: Address, amount: bigint,
): Promise<void> {
    const current = await publicClient.readContract({
        address: token, abi: ERC20_ABI, functionName: "allowance", args: [account.address, core],
    });
    // The largest allowance a token holds, which an unlimited approval sets,
    // already covers every bond: there is nothing to add to it.
    if (current === maxUint256) return;
    const sum = current + amount > maxUint256 ? maxUint256 : current + amount;
    const approve = async (value: bigint): Promise<void> => {
        const hash = await wallet.writeContract({
            chain: wallet.chain ?? null, account, address: token, abi: ERC20_ABI, functionName: "approve", args: [core, value],
        });
        await mined(publicClient, hash, `approveBond: the approval of ${value} of ${token}`);
    };
    const accepts = (value: bigint) => wouldApprove(publicClient, account.address, core, token, value);
    if (current === 0n || await accepts(sum)) {
        await approve(sum);
        return;
    }
    // The token refuses the sum over a standing allowance. Where it would
    // take the standing value again, a change is not what it refuses: the sum
    // is past the largest allowance it holds (one that keeps allowances in 96
    // bits, say). The standing allowance stays when it covers this bond, and
    // is raised to this bond when it does not; it is never lowered.
    if (await accepts(current)) {
        if (current < amount) await approve(amount);
        return;
    }
    // Some tokens accept an approval only from zero or to zero, so the
    // allowance is first set to zero. A commit that lands between the two
    // finds no allowance and is refused whole; it can be sent again.
    await approve(0n);
    try {
        await approve(sum);
    } catch (cause) {
        throw new Error(
            `approveBond: the allowance of ${token} to ${core} is now zero, and no commit was sent. `
            + `The token refuses to change a standing allowance, so the ${current} that stood was set to zero first, `
            + `and the approval of ${sum} after it did not succeed: ${errorMessage(cause)}. `
            + `No token moved. A new attempt approves this bond from zero, or adds to that approval if it is mined later; `
            + `another order that counted on the ${current} needs its bond approved again`,
            { cause },
        );
    }
}

/** Whether `token` would accept `owner`'s approval of `value` to `spender`
 *  now. Throws when the node could not answer: a failed read is no refusal. */
async function wouldApprove(publicClient: PublicClient, owner: Address, spender: Address, token: Address, value: bigint): Promise<boolean> {
    try {
        await publicClient.simulateContract({ account: owner, address: token, abi: ERC20_ABI, functionName: "approve", args: [spender, value] });
        return true;
    } catch (cause) {
        if (contractRefusal(cause) === null) throw cause;
        return false;
    }
}

// ── The two loops ─────────────────────────────────────────────────────────────

/**
 * A party's handling of the credential presentations an order's agreement
 * asks for (`presentationRequestsOf`): it makes its own, for the requests it
 * holds, through its own credential wallet, and checks the counterparty's
 * through the verifiers its tool registered (`registerPresentationVerifier`).
 * The SDK makes no presentation and holds no verifier of its own.
 */
export interface AgentPresentationOpts {
    /** Reads a document a verifier needs by URI; rejects when it cannot. */
    fetchJson: (uri: string) => Promise<unknown>;
    /** The party's own credential wallet: makes a presentation for each
     *  request the party holds, once the commitment is final. Omit it and the
     *  party attaches none. */
    present?: PresentationMaker;
}

export interface OriginateParams extends BuildOfferParams {
    /** The transport to the seller. */
    channel: CoordinationChannel;
    /** The buyer's presentations: those the buyer holds are attached to the
     *  offer, and those the seller holds are checked on its reply. `accept`
     *  is the buyer's own rule over the outcomes; when it returns false the
     *  buyer neither approves its bond nor commits. The buyer signed the
     *  offer before the seller's presentation could be made (the seller makes
     *  it for the signed struct), so the decision this rule governs is the
     *  bond and the commit; the seller, holding both signatures, can still
     *  send the commit, which then fails for want of the buyer's allowance. */
    presentations?: AgentPresentationOpts & { accept?: (presented: readonly AgreementPresentationOutcome[]) => boolean };
    /** Approve the buyer's 2× payment bond to Core before commit (default true).
     *  Set false only if the allowance is already in place. */
    approveBond?: boolean;
}

/**
 * BUYER LOOP — originate a process end-to-end from a discovered process design:
 * instantiate the root order, sign, send the offer over the channel, and — once
 * the seller counter-signs — approve the buyer's bond and submit the two-party
 * commit. Returns the tx result, or `null` if the seller declined / no
 * counterparty answered. The counterparty signature is never fabricated: no
 * counter-signature ⇒ no commit. The commit is sent and not waited for: the
 * caller reads its receipt, and a commit that reverted committed nothing.
 */
export async function originateProcess(
    wallet: WalletClient,
    publicClient: PublicClient,
    addresses: FigaroAddresses,
    params: OriginateParams,
): Promise<TxResult | null> {
    const built = await buildBuyerOffer(wallet, params);
    const opts = params.presentations;
    const orderCtx = { commitment: built.commitment, agreement: built.agreement, specs: params.specs, chainId: params.chainId, contract: params.core };
    const offer = opts?.present
        ? { ...built, presentations: await makePresentationAttachments({ ...orderCtx, role: "buyer", present: opts.present }) }
        : built;
    const signed = await params.channel.sendOffer(params.seller, offer);
    if (!signed?.sellerSig) return null;
    // The reply must be the offer this buyer sent, counter-signed by the seller
    // it went to — never another buyer-signed commitment returned in its place.
    // Checked before anything touches the chain.
    const check = await verifyRaceReply(signed, offer, { chainId: params.chainId, core: params.core });
    if (!check.ok) throw new Error(`originateProcess: the seller's reply is not the offer sent — ${check.reason}`);
    if (opts?.accept) {
        const presented = await checkAgreementPresentations({
            ...orderCtx, attachments: signed.presentations, fetchJson: opts.fetchJson,
            now: Number(await readChainTimestamp(publicClient)), holder: "seller",
        });
        if (!opts.accept(presented)) return null;
    }
    const { commitment, buyerSig, sellerSig } = offerToExecutionInputs({ ...offer, sellerSig: signed.sellerSig });
    if (params.approveBond !== false) {
        await approveBond(wallet, publicClient, addresses.core, params.token, calculateRootApproval(params.payment).buyerApproval);
    }
    // The commit goes with the order fee, as every commit this SDK sends does.
    const { hash } = await commitWithOrderFee(
        wallet, publicClient, addresses, commitment, buyerSig, sellerSig, offer.agreement.provenance?.processDesignHash,
    );
    return { hash };
}

export interface SellerOfferHandlerOpts {
    /** Business gate (the refuse-all floor): the handler counter-signs ONLY when
     *  this returns true. OMIT it and the handler declines every offer — a fresh
     *  integration is autonomous-inert by default; enabling autonomy means
     *  writing this rule (maintainer ruling). `presented` holds the outcome
     *  of each presentation request the buyer holds, checked against the
     *  offer's attachments when `presentations` is given (empty otherwise):
     *  the rule decides what an outcome means for signing. */
    accept?: (offer: CommitmentPayload, presented: readonly AgreementPresentationOutcome[]) => boolean;
    /** The seller's presentations: those the buyer holds are checked before
     *  `accept` runs, and those the seller holds are made for the signed
     *  struct and attached to the reply. */
    presentations?: AgentPresentationOpts;
    /** Economic floor: the operator's bounds on the offer's economic fields
     *  (root-shape, token allowlist, magnitude cap, deadline cap — measured
     *  from the chain's clock, read at each offer). OMIT it and the handler
     *  declines every offer — counter-signing bonds the seller against
     *  attacker-chosen magnitudes/token, so vouching for them is opt-IN. */
    policy?: OfferPolicy;
    /** The clause-spec source for the merkle-leaf seam (`assertAgreementSignable`,
     *  wired through `validateOffer`'s anti-tamper gate): an offer whose
     *  clause breaks its spec, or whose denomination pin disagrees with the
     *  commitment's `token`, is refused (thrown) before counter-signing. OMIT it and the
     *  handler refuses every offer — the caller's own SpecSource (the same one
     *  used to originate or display the offer) is the one to pass here. */
    specs: SpecSource;
    /** Reads the design an offer's agreement names (its provenance leaf):
     *  the process design by its process design hash, every registered agreement
     *  verified against its key; null when it cannot be read. The gate checks
     *  the designer's values against it, and an offer whose design is not read
     *  is refused. */
    readDesign?: (provenance: AgreementProvenance) => Promise<HydratedProcessDesign | null>;
    /** Reads the seller's OWN member profile at acceptance time
     *  (MembersRegistry → metadataURI → IPFS, parsed): the gate accepts an
     *  offer only under a process design that profile binds. OMIT it and the
     *  handler refuses every offer. */
    readProfile?: MemberProfileReader;
    /** Approve the seller's 2× cumulative-value bond before returning the signed
     *  offer, so the allowance is on chain before the buyer commits (default true). */
    approveBond?: boolean;
}

/** The design an inbound payload's agreement names, read through the
 *  operator's `readDesign`; null when the agreement names none, no reader is
 *  given, or the read fails — the gate then refuses an agreement naming a
 *  design. Shared by the offer and the race handlers. */
export async function readOfferDesign(
    payload: CommitmentPayload,
    readDesign?: (provenance: AgreementProvenance) => Promise<HydratedProcessDesign | null>,
): Promise<HydratedProcessDesign | null> {
    const provenance = payload.agreement.provenance;
    if (!provenance || !readDesign) return null;
    try {
        return await readDesign(provenance);
    } catch {
        return null;
    }
}

/**
 * SELLER LOOP — build an `OfferHandler` to register on a channel. On an inbound
 * offer it validates (the anti-tamper gate and the bound-process-design check),
 * applies the accept policy, and — if accepting — approves its bond then
 * counter-signs. A declined offer returns `null` (and does NOT approve the
 * bond); a malformed offer, or one under a process design the seller has not bound,
 * throws. With no `accept` business rule OR no economic `policy` the handler
 * declines everything (both floors); with no `readProfile` it refuses
 * everything; with no `specs` it refuses everything, and it needs `readDesign`
 * or it refuses every offer naming a design — so registering it bare never
 * auto-signs a stranger's offer.
 */
export function makeSellerOfferHandler(
    wallet: WalletClient,
    publicClient: PublicClient,
    addresses: FigaroAddresses,
    opts: SellerOfferHandlerOpts,
): OfferHandler {
    return async (offer: CommitmentPayload): Promise<CommitmentPayload | null> => {
        const chainId = await publicClient.getChainId();
        const chainNow = await readChainTimestamp(publicClient);
        const design = await readOfferDesign(offer, opts.readDesign);
        const present = opts.presentations;
        const presented = present && opts.specs
            ? await checkAgreementPresentations({
                commitment: offer.commitment, agreement: offer.agreement, attachments: offer.presentations, specs: opts.specs,
                chainId, contract: addresses.core, fetchJson: present.fetchJson, now: Number(chainNow), holder: "buyer",
            })
            : [];
        const accept = opts.accept && ((payload: CommitmentPayload) => opts.accept!(payload, presented));
        const countersigned = await counterSignOffer(wallet, offer, { chainId, core: addresses.core, chainNow }, opts.specs, accept, opts.policy, design, opts.readProfile);
        if (!countersigned) return null;
        const signed = present?.present
            ? {
                ...countersigned,
                presentations: [...(countersigned.presentations ?? []), ...await makePresentationAttachments({
                    commitment: countersigned.commitment, agreement: countersigned.agreement, specs: opts.specs,
                    chainId, contract: addresses.core, role: "seller", present: present.present,
                })],
            }
            : countersigned;
        if (opts.approveBond !== false) {
            await approveBond(wallet, publicClient, addresses.core, offer.commitment.token, calculateBonds(offer.commitment.runningTotal, offer.commitment.payment).sellerBond);
        }
        return signed;
    };
}

// ── Multi-order origination (the value-added chain) ───────────────────────────
//
// A DAG of orders under one root. FigaroCore sees a LINEAR sequence of commits
// updating a monotonic cumulative-value accumulator; DAG topology is off-chain
// (each order's parents in its agreement's topology leaf). Beyond the root case:
//   - parents: a sub-order's topology leaf carries its parents' REAL EIP-712
//     order hashes, not the process-design-local ids — so orders are built in
//     dependency order and each order's hash is fed to its children.
//   - cumulative value: each order commits against the running total (root's
//     payment, then + each sub's), which FigaroCore matches exactly — so commits
//     are SUBMITTED in that same order (root first).
//   - N counterparties: each order's own seller counter-signs its own order.
// The walk's single home is `../reconstructOrders.js` (`planProcessOrders` +
// `reconstructOrdersFromProcessDesign`); this module supplies the signing seam.

export interface ChainNodeSpec {
    /** Process design node id (matches `processDesign.agreements[].id`). */
    nodeId: string;
    /** The seller for this node — the buyer's counterparty choice. A single
     *  seller across multiple nodes is fine: bond approval is additive. */
    seller: Address;
    /** This node's payment (the value it adds). */
    payment: bigint;
    /** Per-clause overrides for this node (e.g. its line items). */
    overrides?: Record<string, Record<string, unknown>>;
}

export interface BuildChainParams {
    /** The discovered process design, each agreement's registered agreement
     *  hydrated beside it. */
    processDesign: HydratedProcessDesign;
    token: Address;
    chainId: number;
    core: Address;
    /** One spec per registered agreement (root + subs). */
    nodes: ChainNodeSpec[];
    /** Optional deterministic salt per node (testing). */
    salt?: (nodeId: string) => bigint | undefined;
    /** CHAIN-time deadline (readChainTimestamp) — never the machine clock. */
    deadline: bigint;
    /** The clause-spec source, required: the walk builds each agreement
     *  through the spec-default projection and every order passes the
     *  merkle-leaf sign gate before the buyer signs. */
    specs: SpecSource;
}

/** A buyer-signed offer for one node, in commit order. */
export interface ChainOffer {
    nodeId: string;
    seller: Address;
    offer: CommitmentPayload;
}

/**
 * Build the whole chain's buyer-signed offers, in commit order. Walks the
 * process design through the ONE walk (`reconstructOrdersFromProcessDesign`): the root
 * signs `processId = 0`; sub-orders name the root's derived processId, carry
 * their parents' real order hashes, and commit against the running cumulative
 * value. Every order is signed by the buyer here (in the walk's `onOrder`
 * seam); each seller counter-signs its own via the channel.
 */
export async function buildChainOffers(wallet: WalletClient, params: BuildChainParams): Promise<ChainOffer[]> {
    const account = requireAccount(wallet, "buildChainOffers");
    const buyer = account.address;
    const specs = requireSpecs(params.specs, "buildChainOffers");
    const specByNode = new Map(params.nodes.map((n) => [n.nodeId, n]));
    const out: ChainOffer[] = [];
    await reconstructOrdersFromProcessDesign(params.processDesign, {
        buyer,
        token: params.token,
        chainId: params.chainId,
        core: params.core,
        specs,
        nodes: (planned) => {
            const spec = specByNode.get(planned.nodeId);
            if (!spec) throw new Error(`no seller/payment spec for process design node "${planned.nodeId}"`);
            // The buyer collects this order's data here: each private
            // clause's blinding value is drawn once, over the order's whole
            // clause bag, before the walk hashes it. Any value the bag
            // carries, the design's or the buyer's own overrides', is drawn
            // over, so one override passed to several nodes never repeats a
            // seed across their orders.
            const merged = mergeOverrides(planned.clauses, spec.overrides);
            const overrides = Object.fromEntries(Object.entries(merged).map(([clauseKey, data]) =>
                [clauseKey, withClauseBlinding(specs, clauseKey as Hex, data)]));
            return { ...spec, overrides };
        },
        salt: params.salt,
        deadline: params.deadline,
        onOrder: async (order) => {
            assertAgreementSignable(
                order.agreement, order.commitment.checkoutHash, specs,
                order.commitment, params.processDesign, `Order "${order.nodeId}"`,
            );
            const buyerSig = await wallet.signTypedData({ account, ...order.typedData });
            out.push({
                nodeId: order.nodeId,
                seller: order.seller,
                offer: { commitment: order.commitment, agreement: order.agreement, buyerSig },
            });
        },
    });
    return out;
}

export interface OriginateChainParams extends BuildChainParams {
    channel: CoordinationChannel;
    /** Approve the buyer's 2× total-payment bond before committing (default true). */
    approveBond?: boolean;
}

/**
 * BUYER LOOP (multi-order) — originate a value-added chain end-to-end: build
 * every order (buyer-signed), send each as an offer to its seller, and — once ALL
 * counter-sign — approve the buyer's total bond and submit the commits root-first
 * in cumulative order (each awaited so FigaroCore sees a consistent running
 * total). Any seller declining aborts before any commit, so nothing lands
 * half-built. Returns the ordered tx hashes, or `null` if aborted.
 */
export async function originateChain(
    wallet: WalletClient,
    publicClient: PublicClient,
    addresses: FigaroAddresses,
    params: OriginateChainParams,
): Promise<{ hashes: Hex[] } | null> {
    const offers = await buildChainOffers(wallet, params);

    // N handshakes — one offer per node to its seller. A single decline aborts.
    // Each reply must be the offer sent to that node, counter-signed by its
    // seller; every reply is checked before anything touches the chain.
    const signed: CommitmentPayload[] = [];
    for (const o of offers) {
        const s = await params.channel.sendOffer(o.seller, o.offer);
        if (!s?.sellerSig) return null;
        const check = await verifyRaceReply(s, o.offer, { chainId: params.chainId, core: params.core });
        if (!check.ok) throw new Error(`originateChain: the reply for ${o.nodeId} is not the offer sent — ${check.reason}`);
        signed.push({ ...o.offer, sellerSig: s.sellerSig });
    }

    if (params.approveBond !== false) {
        // Summed over the orders signed, never over `params.nodes`: a node id
        // given twice there is still one order, which takes the last entry.
        const total = signed.reduce((sum, s) => sum + s.commitment.payment, 0n);
        await approveBond(wallet, publicClient, addresses.core, params.token, calculateRootApproval(total).buyerApproval);
    }

    // Ordered commit: root first, subs in cumulative order (== offers order).
    // Each awaited so the next sub commits against the confirmed cumulative value.
    const hashes: Hex[] = [];
    for (const [i, s] of signed.entries()) {
        const { commitment, buyerSig, sellerSig } = offerToExecutionInputs(s);
        // Each order pays its own fee, with its commit.
        const { hash } = await commitWithOrderFee(
            wallet, publicClient, addresses, commitment, buyerSig, sellerSig, s.agreement.provenance?.processDesignHash,
        );
        // A commit that was mined and reverted committed nothing: the next
        // order would be sent against a running total the chain does not hold.
        hashes.push(await mined(publicClient, hash, `originateChain: the commit of ${offers[i].nodeId}, after ${i} of ${signed.length} orders were committed,`));
    }
    return { hashes };
}

/** The buyer of an offer: the wallet's account, which signs. `buyer`, when
 *  given, must be that account; a different address is refused, never
 *  silently replaced by the signer's. */
export interface OfferBuyer {
    buyer?: Address;
}

/** The signing account, once a named buyer is checked against it. */
function signingBuyer(account: Address, named: Address | undefined): Address {
    if (named !== undefined && !hexEqual(named, account)) {
        throw new Error(`buildBuyerOffer: params.buyer ${named} is not the signing account ${account}`);
    }
    return account;
}
