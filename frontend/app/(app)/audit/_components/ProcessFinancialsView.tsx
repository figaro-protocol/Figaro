"use client";

/**
 * ProcessFinancialsView — the financial statements for one process.
 *
 * Reads the process's orders from `useProcessOrders`, projects them through the
 * SDK's `projectAllFinancialStatements` — one statement per seller, holding
 * that seller's own position, plus one consolidated statement that is the
 * process's own ledger (the balance held against the buyer's and the sellers'
 * claims, with no equity and no income) — and draws each, as a document
 * (`statementsDocument`), through the one generic `DocumentView`. The statements are documents like any other (the same
 * `RenderedDocument` shape the invoice and bill of lading use), derived from
 * commit and resolve alone. There
 * is no bespoke financials layout and no per-order "line item" breakdown — the
 * per-seller line detail is the invoice document, carried in the audit bundle.
 *
 * Used by `/audit/view?process=<processId>`.
 */

import { useProcessOrders } from "@/hooks/useProcessOrders";
import { projectAllFinancialStatements } from "@figaro-protocol/sdk/derive";
import { statementsDocument } from "@/lib/data/audit/documentProjection";
import { DownloadAuditBundleButton } from "@/components/runtime/DownloadAuditBundleButton";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { DocumentView, type DocumentBacking } from "./DocumentView";
import type { Order } from "@/lib/core/store";

interface Props {
    processId: string;
}

export function ProcessFinancialsView({ processId }: Props) {
    const read = useProcessOrders(processId);
    // An order read that failed says so in the place of the statements, and
    // shows no statement; the other sections of the page, which read the same
    // orders, then render nothing, so the page says it once.
    if (read.status === "failed") return <NetworkReadFailedNotice what="the orders of this process" testId="financials-read-failed" />;
    if (read.status === "absent") return null;
    if (read.status === "pending") {
        return <p className="text-sm text-ink-muted" data-testid="financials-loading">Loading…</p>;
    }
    return <ProcessFinancials processId={processId} orders={read.value} />;
}

/** Every statement is projected from the process's orders alone: the commit
 *  and resolve events the Core emits on either path (`projectFinancialStatements`). */
const STATEMENT_BACKING: DocumentBacking = {
    boundary: "protocol-enforced",
    source: "derived at read time from the order events",
};

function ProcessFinancials({ processId, orders }: { processId: string; orders: Order[] }) {
    const statements = projectAllFinancialStatements(orders, processId).map(statementsDocument);
    const buyer = orders[0]?.buyer;

    return (
        <div className="space-y-10" data-testid="financials-view">
            {/* Header */}
            <header className="space-y-2">
                <div className="flex items-start justify-between gap-4">
                    <div>
                        <p className="text-xs font-semibold text-ink-muted">
                            Process financials
                        </p>
                        <h2 className="text-xl font-bold text-ink-primary">
                            Financial statements
                        </h2>
                    </div>
                    <DownloadAuditBundleButton processId={processId} orders={orders} />
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono text-ink-body mt-3">
                    <div>
                        <dt className="text-ink-muted">processId</dt>
                        <dd className="break-all" data-testid="financials-process-id">{processId}</dd>
                    </div>
                    {buyer && (
                        <div>
                            <dt className="text-ink-muted">buyer</dt>
                            <dd className="break-all">{buyer}</dd>
                        </div>
                    )}
                </dl>
                <p className="text-[11px] text-ink-muted max-w-2xl mt-3">
                    One statement per seller, holding that seller&apos;s own position, plus
                    one consolidated statement for the process. Cash-basis projection of on-chain commit + resolve
                    events. Each line traces to one or more on-chain events. Not an
                    audited statement under any accounting standard — interpretation
                    under GAAP/IFRS requires accountant judgment. Amounts displayed in
                    the currency&apos;s smallest unit; reconcile against chain from the
                    raw value if per-token decimals matter.
                </p>
            </header>

            {orders.length === 0 ? (
                <p className="text-sm text-ink-muted" data-testid="financials-empty">
                    No orders found for this process: neither the Core nor its
                    batch verifier published a commitment under this processId.
                </p>
            ) : (
                statements.map((document, i) => (
                    <DocumentView key={`${document.genre}-${i}`} document={document} backing={STATEMENT_BACKING} />
                ))
            )}
        </div>
    );
}
