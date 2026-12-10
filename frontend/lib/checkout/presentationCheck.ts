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
 *   - The counterparty's side: before it signs, the page runs the SDK's check
 *     (`checkAgreementPresentations`) and shows each outcome
 *     (`usePresentationOutcomes`). The outcome gates nothing.
 *
 * The verifiers are an open set keyed by standard. This site registers one,
 * the SDK's SD-JWT VC verifier, which takes the issuer's key from the issuer's
 * own metadata through `fetchIssuerDocument`, never from the holder. A
 * request under any other standard is unchecked here, and the page says so.
 */

import { useEffect, useState } from "react";
import { usePublicClient } from "wagmi";
import {
    checkAgreementPresentations,
    makePresentationAttachments,
    presentationRequestsOf,
    registerPresentationVerifier,
    SD_JWT_VC_STANDARD,
    verifySdJwtVcPresentation,
    type AgreementPresentationOutcome,
    type AgreementPresentationRequest,
    type PresentationAttachment,
} from "@figaro-protocol/sdk";
import { encodePresentation, parsePresentation, type PresentationV1 } from "@figaro-protocol/sdk/clauses";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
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

/** The presentation requests of the payload's agreement that `holder`
 *  presents, each with a request that parses. Empty when the payload carries
 *  no agreement, or no spec this page holds declares a request. */
export function presentationRequestsHeldBy(
    payload: Pick<CommitmentPayload, "agreement">,
    holder: PresentationHolder,
): AgreementPresentationRequest[] {
    if (!payload.agreement) return [];
    return presentationRequestsOf(payload.agreement, specSource())
        .filter((r) => r.request.ok && r.request.value.holder === holder);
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
            let now: number | undefined;
            try {
                const block = await publicClient?.getBlock({ blockTag: "latest" });
                if (block) now = Number(block.timestamp);
            } catch {
                now = undefined;
            }
            const outcomes = await checkAgreementPresentations({
                commitment: payload.commitment,
                agreement,
                specs: specSource(),
                chainId,
                contract,
                attachments: payload.presentations,
                fetchJson: fetchIssuerDocument,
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
