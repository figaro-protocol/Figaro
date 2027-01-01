/**
 * presentation — the counterparty's check of a credential presentation, made
 * for one order, against the request the parties signed.
 *
 * A clause carries the request in a committed field of format
 * `presentation-request-v1`, and the presentation in a private stage
 * field of format `presentation-v1` (`presentationFieldsOf`). The
 * holder makes the presentation once the order's commitment is fixed, bound
 * to the order's `orderHash` (`presentationChallenge`). Before it signs, the
 * counterparty's tool runs the verifier it registered for the request's
 * standard and shows the outcome. The tool gates nothing: whether to sign
 * stays the party's own judgment. No contract and no proof program reads the
 * request, the presentation or the outcome.
 *
 * One open registry of verifiers, keyed by the STANDARD string a request
 * names, never by a clause: a builder registers a verifier at runtime under a
 * standard's name (`registerPresentationVerifier`), and a stranger's clause
 * that names a registered standard is checked the same way. The SDK registers
 * none and bundles no list of standards, issuers or verifier addresses; a
 * standard with no verifier here gives `unchecked`, never a pass.
 *
 * What an outcome of kind `verifies-against-request` shows: the presentation
 * verifies under the stated standard, for this order's challenge and
 * audience, with an issuer the request accepts, by the verifier this reader
 * registered. It does not show that the credential's subject is the wallet's
 * holder, that the issuer checked the facts it signed, that the issuer
 * material the holder supplied is the issuer's own (a reader establishes that
 * by its own means), or anything about revocation after the status time.
 */

import { hexEqual, errorMessage } from "./types.js";
import { computeCheckoutHash, type Agreement } from "./agreement.js";
import { computeOrderHash } from "./commitments.js";
import {
    encodePresentation,
    parsePresentation,
    parsePresentationRequest,
    presentationFieldsOf,
    type PresentationRequestV1,
    type PresentationV1,
} from "./clauses/presentationFormats.js";
import { formatValidationErrors } from "./clauses/validate.js";
import type { SpecSource } from "./projection.js";
import type { Address, Commitment, Hex } from "./types.js";

/** The value a presentation is bound to, and the audience it is made for:
 *  see `presentationChallenge`. */
export interface PresentationChallenge {
    /** The order's orderHash, `computeOrderHash(c, chainId, contract)`. */
    challenge: Hex;
    /** `eip155:<chainId>:<contract>`, the contract lower-cased. */
    audience: string;
}

/**
 * The challenge a credential presentation for one order is bound to: the
 * order's `orderHash` under the contract the parties sign for, `FigaroCore`
 * on the direct path or `FigaroBatchVerifier` on the batch path, each under
 * its own EIP-712 domain. The `orderHash` covers the chain id and that
 * contract through the process id, and the order's parties, token, amounts,
 * `checkoutHash`, salt and deadline through the struct hash, so it is fixed
 * once the struct is, before either signature, and differs for any other
 * order. `checkoutHash` covers the committed request and never attested
 * content, so the presentation made against it does not change it. The
 * audience names the chain and the contract for a standard that takes one
 * apart from the challenge. Where each standard places the two values is
 * the verifier's: this function only derives them.
 */
export function presentationChallenge(c: Commitment, chainId: number, contract: Address): PresentationChallenge {
    return {
        challenge: computeOrderHash(c, chainId, contract),
        audience: `eip155:${chainId}:${contract.toLowerCase()}`,
    };
}

/** What a verifier is handed: the signed request, the holder's
 *  presentation, the order's challenge and audience, and a document fetch
 *  the verifier may use for issuer material the presentation points to. */
export interface PresentationCheckInput {
    request: PresentationRequestV1;
    presentation: PresentationV1;
    /** The order's `orderHash` (`presentationChallenge`). */
    challenge: Hex;
    /** `eip155:<chainId>:<contract>` (`presentationChallenge`). */
    audience: string;
    /** Reads a document by URI; rejects when it cannot be read. */
    fetchJson: (uri: string) => Promise<unknown>;
    /** Reads the text at a URI, such as a status list token; rejects when it
     *  cannot be read. Where a verifier needs it and it is absent, the
     *  outcome is unchecked. */
    fetchText?: (uri: string) => Promise<string>;
    /** The time of the check, in seconds since the epoch: the chain's time,
     *  for a counterparty about to sign. A verifier reads it for times the
     *  presentation states (an expiry), and `checkPresentation` for a
     *  request's `maxStatusAge`; where it is needed and absent, the outcome
     *  is unchecked. */
    now?: number;
}

/** What a verifier shows when the presentation verifies under its standard
 *  for the challenge and audience it was handed. */
export interface PresentationShown {
    /** The issuer the presentation names, in the standard's own terms. */
    issuer: string;
    /** What the presentation reveals, in the standard's own terms. */
    disclosed: unknown;
    /** The time, in seconds since the epoch, of the status evidence the
     *  verifier read; absent when it read none. */
    statusAt?: number;
}

/** A verifier's answer when it does not throw: what the presentation shows,
 *  or why this verifier cannot check it (an issuer document it cannot read,
 *  a part of the standard it does not implement). */
export type PresentationVerifierResult =
    | ({ kind: "shown" } & PresentationShown)
    | { kind: "unchecked"; reason: string };

/**
 * A verifier for one presentation standard. It checks the presentation
 * against the request's query, the challenge and the audience, by the
 * standard's own rules, and returns what it shows. It THROWS when the
 * presentation does not verify. The registry checks the standard, the
 * accepted issuers and the status age around it (`checkPresentation`).
 */
export type PresentationVerifier = (input: PresentationCheckInput) => Promise<PresentationVerifierResult>;

/**
 * The outcome of one check, never a pass by default:
 *   - `unchecked`: this tool cannot check it (no verifier for the standard,
 *     no presentation attached, material it cannot read, a status it was
 *     asked for and was not shown). Nothing stands in for the answer.
 *   - `does-not-verify`: the presentation does not verify against the
 *     request for this order: another standard, a verifier's refusal (a
 *     challenge or an audience of another order among them), an issuer the
 *     request does not accept, or a status older than the request accepts.
 *   - `verifies-against-request`: see the module comment for what this shows
 *     and what it does not.
 */
export type PresentationOutcome =
    | { kind: "unchecked"; standard: string; reason: string }
    | { kind: "does-not-verify"; standard: string; reason: string }
    | ({ kind: "verifies-against-request"; standard: string } & PresentationShown);

const VERIFIERS = new Map<string, PresentationVerifier>();

/** Register a verifier under the standard string a request names. Last write
 *  wins. The SDK registers none: a builder registers what its tool can check. */
export function registerPresentationVerifier(standard: string, verifier: PresentationVerifier): void {
    if (standard.length === 0) throw new Error("registerPresentationVerifier: a standard is a non-empty string");
    VERIFIERS.set(standard, verifier);
}

/**
 * Check one presentation against one request, for one order, by the verifier
 * registered for the request's standard. Never throws.
 */
export async function checkPresentation(input: PresentationCheckInput): Promise<PresentationOutcome> {
    const standard = input.request.standard;
    if (input.presentation.standard !== standard) {
        return { kind: "does-not-verify", standard, reason: `the presentation is of standard "${input.presentation.standard}", the request asks for "${standard}"` };
    }
    const verifier = VERIFIERS.get(standard);
    if (!verifier) return { kind: "unchecked", standard, reason: `this tool registered no verifier for the standard "${standard}"` };
    let result: PresentationVerifierResult;
    try {
        result = await verifier(input);
    } catch (err) {
        return { kind: "does-not-verify", standard, reason: errorMessage(err) };
    }
    if (result.kind === "unchecked") return { kind: "unchecked", standard, reason: result.reason };
    const { kind: _shown, ...shown } = result;
    if (input.request.issuers.length > 0 && !input.request.issuers.includes(shown.issuer)) {
        return { kind: "does-not-verify", standard, reason: `the issuer "${shown.issuer}" is not one the request accepts` };
    }
    const maxAge = input.request.maxStatusAge;
    if (maxAge !== undefined) {
        if (shown.statusAt === undefined) return { kind: "unchecked", standard, reason: "the request asks for a status no older than its maxStatusAge, and the verifier read no status" };
        if (input.now === undefined) return { kind: "unchecked", standard, reason: "the request asks for a status no older than its maxStatusAge, and no time of check was given" };
        if (shown.statusAt < input.now - maxAge) {
            return { kind: "does-not-verify", standard, reason: `the status is ${input.now - shown.statusAt} seconds old, older than the ${maxAge} the request accepts` };
        }
    }
    return { kind: "verifies-against-request", standard, ...shown };
}

/** A presentation carried beside an order's commitment, before any
 *  attestation: the clause key, the stage whose set holds the presentation
 *  field, and that set's content. The content holds the presentation field;
 *  the set's blinding field is drawn when a party attests it
 *  (`prepareAttestationContent`), so a carried set may leave it out. It is
 *  private content: it travels to the counterparty and is never pinned in
 *  public. */
export interface PresentationAttachment {
    clause: Hex;
    stage: number;
    content: Record<string, unknown>;
}

/** One presentation request an agreement carries, found by declared format. */
export interface AgreementPresentationRequest {
    /** The clause key of the entry that carries it. */
    clause: Hex;
    /** The stage and field the presentation goes in. */
    stage: number;
    presentationField: string;
    /** The committed request, as read; a request that breaks its format is
     *  carried with its errors. */
    request: ReturnType<typeof parsePresentationRequest>;
}

/** Every presentation request an agreement carries in an entry whose data it
 *  holds and whose spec `specs` resolves, found by declared format
 *  (`presentationFieldsOf`), in the agreement's order. */
export function presentationRequestsOf(agreement: Agreement, specs: SpecSource): AgreementPresentationRequest[] {
    const found: AgreementPresentationRequest[] = [];
    for (const entry of agreement.clauses) {
        const spec = specs.get(entry.clause);
        // An entry read from a stranger's JSON may carry `data: null`: it holds no request.
        if (!spec || entry.data === undefined || entry.data === null) continue;
        const fields = presentationFieldsOf(spec);
        if (!fields) continue;
        const text = Object.prototype.hasOwnProperty.call(entry.data, fields.request) ? entry.data[fields.request] : undefined;
        found.push({ clause: entry.clause, stage: fields.stage, presentationField: fields.presentation, request: parsePresentationRequest(text) });
    }
    return found;
}

/** The outcome for one request of an agreement, with the party that holds it. */
export interface AgreementPresentationOutcome {
    clause: Hex;
    /** The holder the request names; absent when the request does not parse. */
    holder?: "seller" | "buyer";
    outcome: PresentationOutcome;
}

/** What `checkAgreementPresentations` and `makePresentationAttachments`
 *  read: the order and its agreement, the specs, and the contract the
 *  parties sign for (`FigaroCore`, or `FigaroBatchVerifier` on the batch
 *  path). */
export interface OrderPresentationContext {
    commitment: Commitment;
    agreement: Agreement;
    specs: SpecSource;
    chainId: number;
    contract: Address;
}

/**
 * The outcome of every presentation request the order's agreement carries,
 * checked against the attachments carried beside it. `holder`, when given,
 * keeps only the requests that party holds: a counterparty checks what the
 * other party presents. Never throws. An agreement that does not hash to the
 * commitment's `checkoutHash` leaves every outcome unchecked, since its
 * request is then not the one signed.
 */
export async function checkAgreementPresentations(
    ctx: OrderPresentationContext & {
        attachments: readonly PresentationAttachment[] | undefined;
        fetchJson: (uri: string) => Promise<unknown>;
        fetchText?: (uri: string) => Promise<string>;
        now?: number;
        holder?: "seller" | "buyer";
    },
): Promise<AgreementPresentationOutcome[]> {
    const requests = presentationRequestsOf(ctx.agreement, ctx.specs);
    const bound = hexEqual(computeCheckoutHash(ctx.agreement), ctx.commitment.checkoutHash);
    const { challenge, audience } = presentationChallenge(ctx.commitment, ctx.chainId, ctx.contract);
    const out: AgreementPresentationOutcome[] = [];
    for (const req of requests) {
        if (!req.request.ok) {
            const reason = `the committed request does not parse: ${formatValidationErrors(req.request.errors)}`;
            if (ctx.holder === undefined) out.push({ clause: req.clause, outcome: { kind: "unchecked", standard: "", reason } });
            continue;
        }
        const request = req.request.value;
        if (ctx.holder !== undefined && request.holder !== ctx.holder) continue;
        const outcome = await (async (): Promise<PresentationOutcome> => {
            if (!bound) return { kind: "unchecked", standard: request.standard, reason: "the agreement does not hash to the commitment's checkoutHash" };
            const attached = (ctx.attachments ?? []).filter((a) =>
                hexEqual(a.clause, req.clause) && a.stage === req.stage);
            if (attached.length !== 1) {
                return { kind: "unchecked", standard: request.standard, reason: attached.length === 0 ? "no presentation is attached for this request" : "more than one presentation is attached for this request" };
            }
            const content = attached[0]!.content;
            const text = Object.prototype.hasOwnProperty.call(content, req.presentationField) ? content[req.presentationField] : undefined;
            const presentation = parsePresentation(text);
            if (!presentation.ok) {
                return { kind: "does-not-verify", standard: request.standard, reason: `the presentation does not parse: ${formatValidationErrors(presentation.errors)}` };
            }
            return checkPresentation({
                request, presentation: presentation.value, challenge, audience, fetchJson: ctx.fetchJson,
                ...(ctx.fetchText !== undefined && { fetchText: ctx.fetchText }),
                ...(ctx.now !== undefined && { now: ctx.now }),
            });
        })();
        out.push({ clause: req.clause, holder: request.holder, outcome });
    }
    return out;
}

/** The holder's own presentation maker: its credential wallet, asked for a
 *  presentation under the request's standard and query, bound to the
 *  challenge and audience. The SDK makes none. */
export type PresentationMaker = (input: {
    clause: Hex;
    request: PresentationRequestV1;
    challenge: Hex;
    audience: string;
}) => Promise<PresentationV1>;

/**
 * The holder's attachments for the order: one for each request the agreement
 * carries whose `holder` is `role`, each made by `present` for the order's
 * challenge and audience. Call it only once the commitment is final: any
 * later change to the commitment moves the challenge, and the presentation
 * no longer verifies for the order. A request that does not parse is
 * skipped. Throws when `present` throws or returns a presentation that
 * breaks its format.
 */
export async function makePresentationAttachments(
    ctx: OrderPresentationContext & { role: "seller" | "buyer"; present: PresentationMaker },
): Promise<PresentationAttachment[]> {
    const { challenge, audience } = presentationChallenge(ctx.commitment, ctx.chainId, ctx.contract);
    const out: PresentationAttachment[] = [];
    for (const req of presentationRequestsOf(ctx.agreement, ctx.specs)) {
        if (!req.request.ok || req.request.value.holder !== ctx.role) continue;
        const presentation = await ctx.present({ clause: req.clause, request: req.request.value, challenge, audience });
        out.push({ clause: req.clause, stage: req.stage, content: { [req.presentationField]: encodePresentation(presentation) } });
    }
    return out;
}
