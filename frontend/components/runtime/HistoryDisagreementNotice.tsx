"use client";

/**
 * The line a page shows in one place when the connected wallet's service and
 * the page's endpoint return different events that place reads
 * (`useHistoryDisagreementsAmong`, `lib/core/useHistoryDisagreements.ts`).
 * `lead` says what the disagreement does to that place: rows shown as the
 * page's endpoint returned them, or a gate that could not be decided. The
 * rest names the contract events, says that the page cannot tell which of
 * the two is complete, and names the way out of each case
 * (`historyDisagreementSentence`). Nothing renders while the two agree.
 */

import { useHistoryDisagreementsAmong } from "@/lib/core/useHistoryDisagreements";
import { historyDisagreementSentence } from "@/lib/shared/historyDisagreementText";

export interface HistoryDisagreementNoticeProps {
    /** One sentence, ending in a full stop: what the disagreement does here. */
    lead: string;
    /** The events this place reads. */
    eventNames: readonly string[];
    /** The contracts this place reads them from; any contract when absent. */
    contracts?: readonly (string | null | undefined)[];
    testId: string;
}

export function HistoryDisagreementNotice({ lead, eventNames, contracts, testId }: HistoryDisagreementNoticeProps) {
    const found = useHistoryDisagreementsAmong(eventNames, contracts);
    if (found.length === 0) return null;
    return (
        <p role="status" className="text-sm text-warning-fg" data-testid={testId}>
            {lead} {historyDisagreementSentence(found)}
        </p>
    );
}
