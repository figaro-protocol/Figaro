import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import type { AnchorVerificationState } from "@/lib/data/handoff/handoffAnchorState";
import { clauseTitleOrKey } from "@/lib/shared/clauseTitleOrKey";

/**
 * The frame an interaction panel wears (the ECDH ceremony panels
 * AddressDetailPanel, ContentDeliveryPanel and PrivateFilingsPanel, and
 * QrChallengePanel): the section, and its title line beside the declaring
 * clause's title where one clause declared the interaction.
 */
export function CeremonyPanelFrame({ testId, title, clauseKey, children }: {
    testId: string;
    title: string;
    clauseKey?: string;
    children: ReactNode;
}) {
    const clauseTitle = clauseKey ? clauseTitleOrKey(clauseKey) : null;
    return (
        <section className="rounded border border-default bg-paper p-4 space-y-3" data-testid={testId}>
            <div className="flex items-baseline justify-between gap-2">
                <p className="text-xs font-semibold text-ink-muted">{title}</p>
                {clauseTitle && <p className="text-[11px] text-ink-muted">{clauseTitle}</p>}
            </div>
            {children}
        </section>
    );
}

/**
 * The request control every ceremony panel shows the receiving party: one
 * click, one wallet signature over this tab's temporary public key. Once
 * the request is sent from this page it names the seat it waits on
 * (`waitingLabel`). A request found only by this tab's stored key (an
 * earlier load, or the tab this one was duplicated from, whose session
 * storage the browser copied) can be sent again, with the same key.
 */
export function CeremonyRequestButton({ label, waitingLabel, requested, requestedHere, busy, ready, onRequest, testId }: {
    label: string;
    waitingLabel: string;
    requested: boolean;
    /** The request was sent from this page (`useCeremonyChannel`). */
    requestedHere: boolean;
    busy: boolean;
    /** False until the channel is ready and a wallet can sign. */
    ready: boolean;
    onRequest: () => Promise<void>;
    testId: string;
}) {
    return (
        <Button
            type="button"
            variant="outline"
            size="compact"
            onClick={() => void onRequest()}
            disabled={busy || !ready || (requested && requestedHere)}
            data-testid={testId}
            className="py-1.5 rounded border-default text-ink-body hover:bg-paper hover:border-default-strong"
        >
            {requested && requestedHere ? waitingLabel : busy ? "Requesting…" : requested ? `${waitingLabel}. Request again` : label}
        </Button>
    );
}

/**
 * The line a ceremony panel shows on an order of the batch path, in place of
 * its send: the send files its fingerprint through the attestation
 * coordinator, which reads FigaroCore and does not know a batched order.
 */
export function CeremonyBatchPathLine({ testId }: { testId: string }) {
    return (
        <p className="text-xs text-ink-muted" data-testid={testId}>
            This order is on the batch path. Sending from this panel files a fingerprint through the
            attestation coordinator, which does not know a batched order, so no send is offered here.
            A request, and what the counterparty shares, still work.
        </p>
    );
}

/**
 * What a two-way ceremony panel says of the content it received against the
 * chain: the sender's anchor was found and matches, or none is found yet.
 * Nothing while the anchor is still being read. `testIdPrefix` is the
 * panel's (`interaction-address`, `interaction-content`).
 */
export function CeremonyAnchorVerdict({ anchored, testIdPrefix, verified, missing }: {
    anchored: AnchorVerificationState;
    testIdPrefix: string;
    verified: string;
    missing: string;
}) {
    if (anchored === "verified") {
        return <p className="text-xs font-semibold text-success-fg" data-testid={`${testIdPrefix}-verified`}>✓ {verified}</p>;
    }
    if (anchored === "missing") {
        return <p className="text-xs text-warning-fg" data-testid={`${testIdPrefix}-unanchored`}>{missing}</p>;
    }
    return null;
}

/**
 * The lines under a two-way ceremony panel's send: the batch path's line in
 * place of the send, the line shown before either side has asked, the line
 * shown once this side has sent, and the failure line.
 */
export function CeremonyStatusLines({ testIdPrefix, onBatchPath, waiting, waitingText, sent, sentText, error }: {
    testIdPrefix: string;
    onBatchPath: boolean;
    /** Neither side has asked, and nothing was received or sent. */
    waiting: boolean;
    waitingText: string;
    sent: boolean;
    sentText: string;
    error: string | null;
}) {
    return (
        <>
            {onBatchPath && <CeremonyBatchPathLine testId={`${testIdPrefix}-batch-path`} />}
            {waiting && <p className="text-[11px] text-ink-muted" data-testid={`${testIdPrefix}-waiting`}>{waitingText}</p>}
            {sent && <p className="text-xs font-semibold text-success-fg" data-testid={`${testIdPrefix}-sent`}>✓ {sentText}</p>}
            {error && <p className="text-xs text-error-fg" data-testid={`${testIdPrefix}-error`}>{error}</p>}
        </>
    );
}
