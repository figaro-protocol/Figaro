"use client";

/**
 * PresentationRecheck — the check of a committed order's credential
 * presentations, run again on the audit page (`useOrderPresentationRecheck`,
 * `lib/checkout/presentationCheck.ts`).
 *
 * A presentation is private stage content. This page reaches it only as
 * content the connected wallet holds in this browser for one of the order's
 * attestations, checked against the fingerprint that attestation carries
 * (`heldWitnessReader`, `heldPresentationAttachments`). For each presentation
 * request of the signed agreement, whoever holds it, the page shows the
 * SDK's outcome against the committed request, for the order's challenge and
 * audience, at this page's own time: verifies against the request, does not
 * verify (with the verifier's reason), or unchecked (with what was not
 * checked, a presentation this browser does not hold among them). The
 * outcome line and the list of what a verifying presentation does not show
 * are the counterparty's (`PresentationCheck`). Renders nothing when the
 * agreement carries no presentation request, or no spec this page holds
 * declares one.
 */

import { useMemo } from "react";
import type { Agreement } from "@figaro-protocol/sdk";
import { heldPresentationAttachments, useOrderPresentationRecheck } from "@/lib/checkout/presentationCheck";
import { heldWitnessReader } from "@/lib/core/witnessContent";
import type { AttestationRecord } from "@/lib/core/attestationIndexer";
import type { Order } from "@/lib/core/store";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { truncateHex } from "@/lib/shared/formatHex";
import { PresentationOutcomeLine, PRESENTATION_NOT_SHOWN } from "@/components/runtime/PresentationCheck";
import { isoBlockTimestamp } from "@/lib/shared/formatTimestamp";

interface Props {
    order: Order;
    /** The agreement under the order's checkoutHash, as read. */
    agreement: Agreement;
    /** The order's attestations, as the chain's events carry them. */
    attestations: readonly AttestationRecord[];
    /** Whose held copies this page reads: the wallet connected, on this chain. */
    holder: WitnessHolder | null;
    /** Changes as clause specs load, so the requests they declare are found. */
    specsVersion: number;
}

export function PresentationRecheck({ order, agreement, attestations, holder, specsVersion }: Props) {
    const attachments = useMemo(
        () => heldPresentationAttachments(agreement, attestations, heldWitnessReader(holder)),
        // specsVersion: the requests are found through the specs loaded.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [agreement, attestations, holder, specsVersion],
    );
    const read = useOrderPresentationRecheck({ order, agreement, attachments });
    if (read.status === "none") return null;
    const testId = `audit-presentations-${order.orderHash}`;
    return (
        <div className="space-y-2 rounded border border-default px-3 py-2 text-xs" data-testid={testId}>
            <h3 className="text-sm font-semibold text-ink-heading">Credential presentations, checked again here</h3>
            <p className="text-ink-body">
                Each presentation request of the signed agreement, checked against the committed request for this
                order&apos;s challenge and audience. The presentation is private: this page reads only a copy this
                browser holds for one of the order&apos;s attestations, checked against the fingerprint the attestation
                carries. A request with no such copy here is unchecked. No contract read the request, the
                presentation or this outcome.
            </p>
            {read.status === "pending" ? (
                <p className="text-ink-muted" data-testid={`${testId}-reading`}>Checking the presentations against the signed request…</p>
            ) : (
                <>
                    <p className="text-ink-muted" data-testid={`${testId}-time`} data-at={read.checkedAt ?? ""}>
                        {read.checkedAt !== undefined
                            ? `Checked at this page's time, the chain's latest block: ${isoBlockTimestamp(read.checkedAt)}.`
                            : "The chain's time could not be read, so the check ran with no time: a request that asks for a recent status is unchecked."}
                    </p>
                    <ul className="space-y-2">
                        {read.outcomes.map((o, i) => (
                            <li
                                key={`${o.clause}-${i}`}
                                data-testid={`${testId}-outcome`}
                                data-kind={o.outcome.kind}
                                data-clause={o.clause.toLowerCase()}
                            >
                                <p className="text-ink-muted">
                                    Clause {truncateHex(o.clause)}{o.holder ? `, presented by the ${o.holder}` : ""}
                                </p>
                                <PresentationOutcomeLine outcome={o.outcome} />
                            </li>
                        ))}
                    </ul>
                </>
            )}
            <div className="text-ink-muted space-y-1">
                <p>A presentation that verifies does not show:</p>
                <ol className="list-decimal pl-5">
                    {PRESENTATION_NOT_SHOWN.map((line) => <li key={line}>{line}</li>)}
                </ol>
            </div>
        </div>
    );
}
