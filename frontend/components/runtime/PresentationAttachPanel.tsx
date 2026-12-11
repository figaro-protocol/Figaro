"use client";

/**
 * PresentationAttachPanel — the holder's side of a credential presentation,
 * once the order's commitment is fixed and before the holder sends its
 * answer (`lib/checkout/presentationCheck.ts`).
 *
 * For each request of the agreement that this party presents, the panel
 * shows what the signed request asks (the standard, what must be shown, the
 * issuers accepted) and the order's challenge and audience
 * (`presentationChallenge`), which the holder hands to its own credential
 * wallet. The holder pastes or loads the presentation that wallet produced
 * (`PresentationFieldInput`); this site bundles no credential wallet. Once
 * every request holds one, the SDK builds the attachments
 * (`attachLoadedPresentations`) and the panel hands them up; they travel
 * sealed with what the holder sends, as private content: a seller's answer
 * to a draft on `/sign`, or a signed order its signer shares
 * (`CommitmentSharePanel`), the buyer's own order among them. Attaching is the holder's
 * choice: the counterparty sees an unchecked outcome for a request with none.
 *
 * The panel hands the attachments up only once this browser keeps them for
 * the connected wallet (`keepOwnPresentations`), under the order's hash for
 * the contract they were made for: the attestation rail offers them when the
 * wallet attests the order's stage. Where they cannot be kept, the panel says
 * so and hands up none, so nothing leaves with them.
 */

import { useEffect, useMemo, useState } from "react";
import { presentationChallenge, type PresentationAttachment } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { parsePresentation, type PresentationV1 } from "@figaro-protocol/sdk/clauses";
import { attachLoadedPresentations, presentationRequestsHeldBy, type PresentationHolder } from "@/lib/checkout/presentationCheck";
import { PresentationFieldInput } from "@/components/runtime/PresentationFieldInput";
import { extractErrorMessage } from "@/lib/shared/errors";
import { keepOwnPresentations } from "@/lib/core/witnessContent";
import { useWitnessHolder } from "@/lib/core/useWitnessHolder";
import { truncateHex } from "@/lib/shared/formatHex";

export function PresentationAttachPanel({
    payload,
    chainId,
    contract,
    role,
    onAttachments,
    testId,
}: {
    payload: CommitmentPayload;
    chainId: number;
    /** The contract the order is signed for. */
    contract: `0x${string}`;
    /** The party this wallet is in the order. */
    role: PresentationHolder;
    /** The attachments once every request holds a presentation; null otherwise. */
    onAttachments: (attachments: PresentationAttachment[] | null) => void;
    testId: string;
}) {
    const requests = useMemo(() => presentationRequestsHeldBy(payload, role), [payload, role]);
    const { challenge, audience } = useMemo(
        () => presentationChallenge(payload.commitment, chainId, contract),
        [payload, chainId, contract],
    );
    // The encoded presentation loaded for each request, by clause key.
    const [loaded, setLoaded] = useState<Record<string, string>>({});
    const [failure, setFailure] = useState<string | null>(null);
    const holder = useWitnessHolder();

    useEffect(() => {
        const presentations = new Map<string, PresentationV1>();
        for (const r of requests) {
            const read = parsePresentation(loaded[r.clause.toLowerCase()]);
            if (read.ok) presentations.set(r.clause.toLowerCase(), read.value);
        }
        if (requests.length === 0 || presentations.size !== requests.length) {
            onAttachments(null);
            return;
        }
        let live = true;
        attachLoadedPresentations({ payload, chainId, contract, role, loaded: presentations }).then(
            (attachments) => {
                if (!live) return;
                if (keepOwnPresentations(holder, { commitment: payload.commitment, chainId, contract, attachments }) === "refused") {
                    setFailure("This browser could not keep your presentation for this wallet, so it is not attached. Connect the wallet and allow this site to store data, then load it again.");
                    onAttachments(null);
                    return;
                }
                setFailure(null);
                onAttachments(attachments);
            },
            (err: unknown) => { if (live) { setFailure(extractErrorMessage(err, "The presentations could not be attached.")); onAttachments(null); } },
        );
        return () => { live = false; };
        // onAttachments is the caller's setter.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loaded, requests, payload, chainId, contract, role, holder]);

    if (requests.length === 0) return null;
    return (
        <div className="space-y-3 rounded border border-default px-3 py-2 text-xs" data-testid={testId}>
            <h3 className="font-semibold text-ink-body">Credential presentations you present</h3>
            <p className="text-ink-body">
                The signed terms ask you, the {role}, to present a credential. Hand the request and this
                order&apos;s challenge to your own credential wallet, then paste or load what it produced.
                It travels sealed to the counterparty with the order you send, and its check is theirs.
            </p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-ink-body">
                <dt className="text-ink-muted">Challenge</dt>
                <dd className="font-mono break-all" data-testid={`${testId}-challenge`}>{challenge}</dd>
                <dt className="text-ink-muted">Audience</dt>
                <dd className="font-mono break-all" data-testid={`${testId}-audience`}>{audience}</dd>
            </dl>
            {requests.map((r) => {
                if (!r.request.ok) return null;
                const req = r.request.value;
                const key = r.clause.toLowerCase();
                return (
                    <div key={key} className="space-y-1 border-t border-default pt-2" data-testid={`${testId}-request`} data-clause={key}>
                        <p className="text-ink-muted">Clause {truncateHex(r.clause)} · standard <span className="font-mono">{req.standard}</span></p>
                        <pre className="whitespace-pre-wrap break-all font-mono text-[11px] text-ink-body">{JSON.stringify(req.query, null, 2)}</pre>
                        <p className="text-ink-body">
                            {req.issuers.length > 0 ? `Issuers accepted: ${req.issuers.join(", ")}` : "Any issuer: the counterparty judges the one shown."}
                        </p>
                        <PresentationFieldInput
                            value={loaded[key] ?? ""}
                            onChange={(next) => setLoaded((prev) => {
                                const copy = { ...prev };
                                if (next === undefined) delete copy[key];
                                else copy[key] = next;
                                return copy;
                            })}
                            testId={`${testId}-input-${key}`}
                        />
                    </div>
                );
            })}
            {failure && <p className="text-error-fg break-all" data-testid={`${testId}-failed`}>{failure}</p>}
        </div>
    );
}
