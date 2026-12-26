"use client";

/**
 * PresentationCheck — what the counterparty's check of a credential
 * presentation showed, before it signs (`usePresentationOutcomes`,
 * `lib/checkout/presentationCheck.ts`).
 *
 * One line for each request the other party presents: the presentation
 * verifies against the signed request, does not verify (with the verifier's
 * reason), or was not checked here (with what was not checked). Under the
 * outcomes, what a presentation that verifies does not show, and that the
 * outcome gates nothing: whether to sign stays the reader's decision. Renders
 * nothing when the agreement carries no request the other party presents.
 * The outcome line and the list of what is not shown are also the audit
 * page's, where the check runs again once the order is committed
 * (`PresentationRecheck`).
 */

import { useChainId } from "wagmi";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import type { PresentationOutcome } from "@figaro-protocol/sdk";
import { presentationRequestsHeldBy, usePresentationOutcomes, type PresentationHolder } from "@/lib/checkout/presentationCheck";
import { truncateHex } from "@/lib/shared/formatHex";
import { isoBlockTimestamp } from "@/lib/shared/formatTimestamp";

/** What a presentation that verifies against its request does not show, as
 *  the SDK's module comment states it (`sdk/src/presentation.ts`). */
export const PRESENTATION_NOT_SHOWN = [
    "that the credential's subject is the holder of the wallet that signs this order;",
    "that the issuer checked the facts it signed;",
    "that the issuer's key the check used is the issuer's own: establish that by your own means;",
    "anything about revocation after the time of the status shown.",
] as const;

export function PresentationOutcomeLine({ outcome }: { outcome: PresentationOutcome }) {
    if (outcome.kind === "verifies-against-request") {
        return (
            <div className="space-y-1">
                <p className="text-ink-body">
                    The presentation verifies under the standard {outcome.standard} against the signed request,
                    for this order&apos;s challenge, by the verifier this page registered.
                </p>
                <p className="text-ink-body break-all">
                    Issuer it names: <span className="font-mono" data-testid="presentation-issuer">{outcome.issuer}</span>
                </p>
                {outcome.statusAt !== undefined && (
                    <p className="text-ink-body">
                        Status shown as of {isoBlockTimestamp(outcome.statusAt)}.
                    </p>
                )}
                <details>
                    <summary className="cursor-pointer text-ink-muted">What it discloses</summary>
                    <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-[11px]" data-testid="presentation-disclosed">
                        {JSON.stringify(outcome.disclosed, null, 2)}
                    </pre>
                </details>
            </div>
        );
    }
    if (outcome.kind === "does-not-verify") {
        return (
            <p className="text-error-fg break-all">
                The presentation does not verify against the signed request: {outcome.reason}
            </p>
        );
    }
    return (
        <p className="text-warning-fg break-all">
            This page did not check it{outcome.standard ? ` (standard ${outcome.standard})` : ""}: {outcome.reason}
        </p>
    );
}

interface Props {
    /** The order as received, with the presentations it carries. */
    payload: CommitmentPayload;
    /** The contract the order is signed for; undefined while it is read. */
    contract: `0x${string}` | undefined;
    /** The party whose presentations are checked: the other party. */
    holder: PresentationHolder;
    testId: string;
}

export function PresentationCheck(props: Props) {
    // Read before any chain hook: an agreement with no request the holder
    // presents renders nothing and reads nothing.
    if (presentationRequestsHeldBy(props.payload, props.holder).length === 0) return null;
    return <PresentationOutcomesCard {...props} />;
}

function PresentationOutcomesCard({ payload, contract, holder, testId }: Props) {
    const chainId = useChainId();
    const read = usePresentationOutcomes({ payload, chainId, contract, holder });
    if (read.status === "none") return null;
    return (
        <div className="space-y-2 rounded border border-default px-3 py-2 text-xs" data-testid={testId}>
            <h3 className="font-semibold text-ink-body">Credential presentations from the {holder}</h3>
            {read.status === "pending" ? (
                <p className="text-ink-muted" data-testid={`${testId}-reading`}>Checking the presentations against the signed request…</p>
            ) : (
                <ul className="space-y-2">
                    {read.outcomes.map((o, i) => (
                        <li key={`${o.clause}-${i}`} data-testid={`${testId}-outcome`} data-kind={o.outcome.kind} data-clause={o.clause.toLowerCase()}>
                            <p className="text-ink-muted">Clause {truncateHex(o.clause)}</p>
                            <PresentationOutcomeLine outcome={o.outcome} />
                        </li>
                    ))}
                </ul>
            )}
            <div className="text-ink-muted space-y-1" data-testid={`${testId}-limits`}>
                <p>A presentation that verifies does not show:</p>
                <ol className="list-decimal pl-5">
                    {PRESENTATION_NOT_SHOWN.map((line) => <li key={line}>{line}</li>)}
                </ol>
                <p>This check gates nothing: whether to sign stays your decision.</p>
            </div>
        </div>
    );
}
