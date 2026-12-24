import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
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
