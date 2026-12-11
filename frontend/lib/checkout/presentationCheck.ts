"use client";

/**
 * presentationCheck — a credential presentation in this frontend, on both
 * sides of an order, read through the SDK's presentation module
 * (`@figaro-protocol/sdk`, `presentation.ts`).
 *
 * A clause carries a presentation request in a committed field and the
 * presentation in a private stage field; the SDK finds both by their declared
 * format, never by a field's or a clause's name (`presentationRequestsOf`).
 *
 *   - The holder's side: the page shows the request and the order's challenge,
 *     and takes a presentation its own credential wallet made, pasted or
 *     loaded from a file (`readPresentationText`). This site bundles no
 *     credential wallet. The attachments are built by the SDK
 *     (`makePresentationAttachments`), with the loaded presentation as the
 *     holder's maker (`attachLoadedPresentations`).
 *     The holder's answer to a draft (`/sign`) and the order it shares once
 *     signed (`CommitmentSharePanel`) carry them (`withPresentations`).
 *   - The counterparty's side: before it signs, the page runs the SDK's check
 *     (`checkAgreementPresentations`) and shows each outcome
 *     (`usePresentationOutcomes`). The outcome gates nothing.
 *   - The holder's attestation, once the order is committed: the
 *     presentation it sent with the order is kept in this browser
 *     (`keepOwnPresentations`), and the attestation rail offers it as the
 *     value of the stage's presentation field, chosen by the field's declared
 *     format (`heldPresentationPresets`). The party files it, or another, by
 *     its own act.
 *   - The audit's side, once the order is committed: the page runs the same
 *     check again, at its own time, over the presentations this browser holds
 *     for the order's attestations, each checked against the fingerprint the
 *     attestation carries (`heldPresentationAttachments`,
 *     `useOrderPresentationRecheck`). The order's signed commitment and the
 *     contract it was signed for are read from its committed row on its own
 *     path (`signedOrderOnPath`); where either cannot be read, every request
 *     is unchecked.
 *
 * The verifiers are an open set keyed by standard. This site registers one,
 * the SDK's SD-JWT VC verifier, which takes the issuer's key from the issuer's
 * own metadata through `fetchIssuerDocument`, never from the holder. A
 * request under any other standard is unchecked here, and the page says so.
 */

import { useEffect, useState } from "react";
import { useChainId, usePublicClient } from "wagmi";
import {
    checkAgreementPresentations,
    makePresentationAttachments,
    presentationRequestsOf,
    registerPresentationVerifier,
    SD_JWT_VC_STANDARD,
    verifySdJwtVcPresentation,
    type Agreement,
    type AgreementPresentationOutcome,
    type AgreementPresentationRequest,
    type Commitment,
    type PresentationAttachment,
    type PresentationOutcome,
} from "@figaro-protocol/sdk";
import { PRESENTATION_FORMAT, encodePresentation, parsePresentation, type FieldSpec, type PresentationV1 } from "@figaro-protocol/sdk/clauses";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import type { Order } from "@/lib/core/store";
import { committedRowCommitment, namedPathContract } from "@/lib/core/signedCommitment";
import { heldOwnPresentation, type WitnessPlace } from "@/lib/core/witnessContent";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { hexEqual } from "@/lib/shared/evm";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { fetchCappedContent } from "@/lib/shared/ipfsService";
import { safeJsonFromResponse, safeJsonParse } from "@/lib/shared/safeJson";
import { extractErrorMessage } from "@/lib/shared/errors";

registerPresentationVerifier(SD_JWT_VC_STANDARD, verifySdJwtVcPresentation);

/** A party of an order, as a presentation request names it. */
export type PresentationHolder = "seller" | "buyer";

/** The document at `uri`, read size-capped and parsed without prototype keys;
 *  rejects when it cannot be read or is not JSON. The verifier reads the
 *  issuer's metadata and key set through it. */
async function fetchIssuerDocument(uri: string): Promise<unknown> {
    const res = await fetchCappedContent(uri);
    if (!res.ok) throw new Error(`${uri} answered ${res.status}`);
    const doc = await safeJsonFromResponse(res);
    if (doc === null) throw new Error(`${uri} is not a JSON document`);
    return doc;
}

/** The text at `uri`, read size-capped; rejects when it cannot be read. The
 *  verifier reads a credential's status list token through it. */
async function fetchIssuerText(uri: string): Promise<string> {
    const res = await fetchCappedContent(uri);
    if (!res.ok) throw new Error(`${uri} answered ${res.status}`);
    return res.text();
}

/** The presentation requests of the payload's agreement that `holder`
 *  presents, each with a request that parses. Empty when the payload carries
 *  no agreement, an agreement whose entries are malformed (a received payload
 *  carries what its sender wrote; its terms check says what is wrong), or no
 *  spec this page holds declares a request. */
export function presentationRequestsHeldBy(
    payload: Pick<CommitmentPayload, "agreement">,
    holder: PresentationHolder,
): AgreementPresentationRequest[] {
    if (!payload.agreement) return [];
    let requests: AgreementPresentationRequest[];
    try {
        requests = presentationRequestsOf(payload.agreement, specSource());
    } catch {
        return [];
    }
    return requests.filter((r) => r.request.ok && r.request.value.holder === holder);
}

/** What the holder pasted or loaded, read as a presentation: any JSON object
 *  in the presentation format, which is kept in its canonical form. */
export type PresentationTextRead =
    | { ok: true; presentation: PresentationV1; encoded: string }
    | { ok: false; reason: string };

/** Read a presentation the holder's own wallet produced. The text is JSON of
 *  the presentation format; key order and spacing do not matter. */
export function readPresentationText(text: string): PresentationTextRead {
    const value = safeJsonParse<unknown>(text.trim());
    if (value === null) return { ok: false, reason: "The text is not JSON." };
    let encoded: string;
    try {
        encoded = encodePresentation(value as PresentationV1);
    } catch (err) {
        return { ok: false, reason: extractErrorMessage(err, "The text is not a presentation.") };
    }
    const reread = parsePresentation(encoded);
    if (!reread.ok) return { ok: false, reason: reread.errors.map((e) => `${e.path}: ${e.message}`).join("; ") };
    return { ok: true, presentation: reread.value, encoded };
}

/** The holder's attachments for the order, one for each request `role`
 *  presents, made from the presentations it loaded, keyed by clause key.
 *  Throws when a request has no loaded presentation. */
export async function attachLoadedPresentations(args: {
    payload: CommitmentPayload;
    chainId: number;
    contract: `0x${string}`;
    role: PresentationHolder;
    loaded: ReadonlyMap<string, PresentationV1>;
}): Promise<PresentationAttachment[]> {
    if (!args.payload.agreement) return [];
    return makePresentationAttachments({
        commitment: args.payload.commitment,
        agreement: args.payload.agreement,
        specs: specSource(),
        chainId: args.chainId,
        contract: args.contract,
        role: args.role,
        present: async ({ clause }) => {
            const presentation = args.loaded.get(clause.toLowerCase());
            if (!presentation) throw new Error(`No presentation is loaded for the request of clause ${clause}.`);
            return presentation;
        },
    });
}

/** The payload as the holder sends it: its own attachments in place of any
 *  the payload carried for the same clause and stage. The payload itself when
 *  there are none. */
export function withPresentations(
    payload: CommitmentPayload,
    own: readonly PresentationAttachment[] | null,
): CommitmentPayload {
    if (!own || own.length === 0) return payload;
    return {
        ...payload,
        presentations: [
            ...(payload.presentations ?? []).filter((a) => !own.some((o) => hexEqual(o.clause, a.clause) && o.stage === a.stage)),
            ...own,
        ],
    };
}

/** The time of the chain's latest block, in seconds since the epoch; undefined
 *  when it cannot be read. A check that needs a time and has none is then
 *  unchecked (`checkPresentation`). */
async function chainNow(publicClient: ReturnType<typeof usePublicClient>): Promise<number | undefined> {
    try {
        const block = await publicClient?.getBlock({ blockTag: "latest" });
        return block ? Number(block.timestamp) : undefined;
    } catch {
        return undefined;
    }
}

/** The read of the outcomes: `none` when the agreement carries no request the
 *  holder presents, `pending` while the check runs. */
export type PresentationOutcomesRead =
    | { status: "none" }
    | { status: "pending" }
    | { status: "present"; outcomes: AgreementPresentationOutcome[] };

/**
 * The outcome of each presentation request `holder` presents in the payload's
 * agreement, checked against the presentations the payload carries, for the
 * contract the order is signed for. The time of the check is the chain's
 * latest block; when it cannot be read the check runs without one, and a
 * request that asks for a status age is then unchecked. Null `args` reads
 * nothing.
 */
export function usePresentationOutcomes(args: {
    payload: CommitmentPayload;
    chainId: number;
    contract: `0x${string}` | undefined;
    holder: PresentationHolder;
} | null): PresentationOutcomesRead {
    const publicClient = usePublicClient();
    const payload = args?.payload;
    const holder = args?.holder;
    const chainId = args?.chainId;
    const contract = args?.contract;
    const held = payload && holder ? presentationRequestsHeldBy(payload, holder).length : 0;
    const [read, setRead] = useState<{ key: unknown; outcomes: AgreementPresentationOutcome[] } | null>(null);
    useEffect(() => {
        if (!payload?.agreement || !holder || chainId === undefined || !contract || held === 0) return;
        let live = true;
        const agreement = payload.agreement;
        void (async () => {
            const now = await chainNow(publicClient);
            const outcomes = await checkAgreementPresentations({
                commitment: payload.commitment,
                agreement,
                specs: specSource(),
                chainId,
                contract,
                attachments: payload.presentations,
                fetchJson: fetchIssuerDocument,
                fetchText: fetchIssuerText,
                holder,
                ...(now !== undefined && { now }),
            });
            if (live) setRead({ key: payload, outcomes });
        })();
        return () => { live = false; };
        // publicClient is read once per payload.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [payload, holder, chainId, contract, held]);
    if (held === 0 || !payload) return { status: "none" };
    if (!read || read.key !== payload || !contract) return { status: "pending" };
    return { status: "present", outcomes: read.outcomes };
}

/** The order's signed commitment and the contract it was signed for, read
 *  from its committed row on the path that emitted it, or why they could
 *  not be read. */
export type SignedOrderRead =
    | { ok: true; commitment: Commitment; contract: `0x${string}` }
    | { ok: false; reason: string };

/**
 * The signed commitment of a committed order, and the contract it was signed
 * for: the row's own fields, its root's id restored, hashed under the domain
 * of the path whose contract emitted it (`committedRowCommitment`). The
 * contract is the one that path names here; no other address stands in for
 * it. A row whose path was not read, or whose fields do not hash to its order
 * hash, gives the reason instead.
 */
export function signedOrderOnPath(order: Order, chainId: number): SignedOrderRead {
    if (!order.path) {
        return { ok: false, reason: "the path this order was committed on was not read, so its challenge and its audience are not known here" };
    }
    const contract = namedPathContract(order.path);
    if (!contract) return { ok: false, reason: `this deployment names no contract for the ${order.path} path, so the order's audience is not known here` };
    if (!order.token || !order.checkoutHash) return { ok: false, reason: "the order's committed row carries no token or no checkoutHash" };
    let commitment: Commitment | null;
    try {
        commitment = committedRowCommitment({
            processId: order.processId as `0x${string}`,
            buyer: order.buyer as `0x${string}`,
            seller: order.seller as `0x${string}`,
            token: order.token as `0x${string}`,
            payment: order.payment,
            runningTotal: order.runningTotal,
            checkoutHash: order.checkoutHash as `0x${string}`,
            salt: order.salt,
            commitDeadline: order.commitDeadline,
            orderHash: order.orderHash,
        }, chainId, order.path);
    } catch {
        commitment = null;
    }
    if (!commitment) return { ok: false, reason: "the order's committed row does not hash to its order hash on its path" };
    return { ok: true, commitment, contract };
}

/**
 * The presentations this reader holds for an order, as attachments: for each
 * presentation request of the agreement, the presentation field of every
 * attestation at the request's clause and stage whose content `read` returns
 * (the reader's own held copy, checked against the attestation's
 * fingerprint: `heldWitnessReader`). Distinct presentations are kept apart,
 * so two different ones for one request leave it unchecked
 * (`checkAgreementPresentations`). An attestation the reader holds no content
 * for adds nothing.
 */
export function heldPresentationAttachments(
    agreement: Agreement,
    attestations: readonly WitnessPlace[],
    read: (place: WitnessPlace) => { values: Record<string, unknown> | null } | null,
): PresentationAttachment[] {
    const out: PresentationAttachment[] = [];
    for (const req of presentationRequestsOf(agreement, specSource())) {
        const seen = new Set<string>();
        for (const place of attestations) {
            if (!hexEqual(String(place.clauseId), req.clause) || place.stage !== req.stage) continue;
            const values = read(place)?.values;
            if (!values || !Object.prototype.hasOwnProperty.call(values, req.presentationField)) continue;
            const text = values[req.presentationField];
            if (typeof text !== "string" || seen.has(text)) continue;
            seen.add(text);
            out.push({ clause: req.clause, stage: req.stage, content: { [req.presentationField]: text } });
        }
    }
    return out;
}

/**
 * Every presentation request of a committed order's agreement, checked again
 * against `attachments` for the order's challenge and audience, by the
 * verifiers this site registers. Every request is reported, whoever holds it.
 * Where the signed commitment or its contract cannot be read
 * (`signedOrderOnPath`), every request is unchecked, with that reason.
 * `now` is the time of this check; `fetchJson` reads the issuer's documents.
 */
export async function recheckOrderPresentations(args: {
    order: Order;
    agreement: Agreement;
    chainId: number;
    attachments: readonly PresentationAttachment[];
    now?: number;
    fetchJson?: (uri: string) => Promise<unknown>;
}): Promise<AgreementPresentationOutcome[]> {
    const signed = signedOrderOnPath(args.order, args.chainId);
    if (!signed.ok) {
        return presentationRequestsOf(args.agreement, specSource()).map((r): AgreementPresentationOutcome => {
            const outcome: PresentationOutcome = { kind: "unchecked", standard: r.request.ok ? r.request.value.standard : "", reason: signed.reason };
            return r.request.ok ? { clause: r.clause, holder: r.request.value.holder, outcome } : { clause: r.clause, outcome };
        });
    }
    return checkAgreementPresentations({
        commitment: signed.commitment,
        agreement: args.agreement,
        specs: specSource(),
        chainId: args.chainId,
        contract: signed.contract,
        attachments: args.attachments,
        fetchJson: args.fetchJson ?? fetchIssuerDocument,
        fetchText: fetchIssuerText,
        ...(args.now !== undefined && { now: args.now }),
    });
}

/** The read of an order's check run again: `none` when the agreement carries
 *  no presentation request, `pending` while the check runs. `checkedAt` is
 *  the chain time the check used, undefined when it could not be read. */
export type PresentationRecheckRead =
    | { status: "none" }
    | { status: "pending" }
    | { status: "present"; outcomes: AgreementPresentationOutcome[]; checkedAt: number | undefined };

/**
 * The check of a committed order's presentations, run again at this page's
 * own time, the chain's latest block (`recheckOrderPresentations`). Runs
 * again when the order, the agreement, the requests the loaded specs find in
 * it, or the attachments change. Null `args` reads nothing.
 */
export function useOrderPresentationRecheck(args: {
    order: Order;
    agreement: Agreement;
    attachments: readonly PresentationAttachment[];
} | null): PresentationRecheckRead {
    const publicClient = usePublicClient();
    const chainId = useChainId();
    const requests = args ? presentationRequestsOf(args.agreement, specSource()).length : 0;
    const key = args && requests > 0
        ? JSON.stringify([chainId, args.order.orderHash, args.order.path ?? null, args.agreement.clauses.map((c) => c.clause), requests, args.attachments])
        : null;
    const [read, setRead] = useState<{ key: string; outcomes: AgreementPresentationOutcome[]; checkedAt: number | undefined } | null>(null);
    useEffect(() => {
        if (!key || !args) return;
        let live = true;
        void (async () => {
            const now = await chainNow(publicClient);
            const outcomes = await recheckOrderPresentations({ ...args, chainId, ...(now !== undefined && { now }) });
            if (live) setRead({ key, outcomes, checkedAt: now });
        })();
        return () => { live = false; };
        // The key stands for the inputs; publicClient is read once per key.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    if (!key) return { status: "none" };
    if (!read || read.key !== key) return { status: "pending" };
    return { status: "present", outcomes: read.outcomes, checkedAt: read.checkedAt };
}

/** A value the attestation rail offers a field's input, with the words the
 *  party reads on the button. */
export interface HeldPresentationPreset {
    label: string;
    value: string;
}

/**
 * The presentation the holder sent with an order, offered for one field of an
 * attestation at the order's clause and stage: a field whose declared format
 * is the presentation format, and a presentation this browser keeps for the
 * order, clause and stage (`heldOwnPresentation`). The label names the request
 * it answers, by the standard the presentation declares, which is the
 * request's own. Empty for any other field, and where none is kept.
 */
export function heldPresentationPresets(
    holder: WitnessHolder | null | undefined,
    place: { orderHash: string; clauseKey: string; stage: number },
    field: FieldSpec,
): HeldPresentationPreset[] {
    if (field.type !== "string" || field.format !== PRESENTATION_FORMAT) return [];
    const value = heldOwnPresentation(holder, { orderHash: place.orderHash, clause: place.clauseKey, stage: place.stage, field: field.name });
    if (value === null) return [];
    const read = parsePresentation(value);
    if (!read.ok) return [];
    return [{ label: `Use the presentation you sent with this order, for this clause's ${read.value.standard} request`, value }];
}
