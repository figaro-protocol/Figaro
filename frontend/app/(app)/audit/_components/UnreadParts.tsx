import type { Unread } from "@figaro-protocol/sdk/derive";
import { MISSING_PARTS_HEADING } from "@/lib/data/audit/types";

/**
 * The parts the evidence on the audit page does not contain, each with the
 * reason the reader gave. It carries the entries of the PDF's "What this
 * evidence file does not contain" page that the page reads too, and the
 * page's own: an order's signatures, which the page checks and the PDF does
 * not carry. States what is missing and draws no conclusion about why.
 * Renders nothing when no part is missing. Another page that lists what its
 * read lacks (the data explorer's wallet view, `/evidence-display`) names
 * its own heading and test id.
 */
export function UnreadParts({
    missing,
    heading = MISSING_PARTS_HEADING,
    testId = "audit-missing-parts",
}: {
    missing: readonly Unread[];
    heading?: string;
    testId?: string;
}) {
    if (missing.length === 0) return null;
    return (
        <div className="space-y-2 border border-default rounded-section p-5" data-testid={testId}>
            <h3 className="text-sm font-semibold text-ink-heading">{heading}</h3>
            <ul className="space-y-2 text-sm text-ink-body">
                {missing.map((m, i) => (
                    <li key={i}>
                        <p>{m.part}</p>
                        {m.orderHash && <p className="text-xs font-mono text-ink-muted break-all">order {m.orderHash}</p>}
                        <p className="text-xs text-ink-muted">{m.reason}</p>
                    </li>
                ))}
            </ul>
        </div>
    );
}
