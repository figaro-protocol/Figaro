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
 * commit and resolve, and the order fee each commit's sender paid beside it,
 * read from the transaction that committed the order, its own or the one that
 * landed its batch (`readOrderFeesPaid`), and counted to whoever paid it, in
 * ETH. There
 * is no bespoke financials layout and no per-order "line item" breakdown — the
 * per-seller line detail is the invoice document, carried in the audit bundle.
 *
 * Used by `/audit/view?process=<processId>`.
 */

import { useEffect, useState } from "react";
import { useChainId } from "wagmi";
import { useProcessOrders } from "@/hooks/useProcessOrders";
import { readOrderFeesPaid, withOrderFees, type OrderFeesPaid } from "@/lib/data/audit/orderFeesPaid";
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

/** Every statement is projected from the process's orders: the commit and
 *  resolve events the Core emits on either path (`projectFinancialStatements`),
 *  and the order fee read from each commit's transaction. */
const STATEMENT_BACKING: DocumentBacking = {
    boundary: "protocol-enforced",
    source: "derived at read time from the order events and the commit transactions",
};

/** The order fees the commits paid: in flight, read, or a read that failed. */
type FeesRead = { status: "pending" } | { status: "read"; value: OrderFeesPaid } | { status: "failed" };

function useOrderFeesPaid(orders: readonly Order[]): FeesRead {
    const chainId = useChainId();
    const hashes = orders.map((o) => o.orderHash).join(",");
    const [read, setRead] = useState<FeesRead & { of?: string }>({ status: "pending" });
    useEffect(() => {
        let live = true;
        const of = `${chainId}:${hashes}`;
        readOrderFeesPaid(chainId, hashes ? hashes.split(",") : [])
            .then((value) => { if (live) setRead({ status: "read", value, of }); })
            .catch(() => { if (live) setRead({ status: "failed", of }); });
        return () => { live = false; };
    }, [chainId, hashes]);
    // A read made for other orders is not these orders' answer.
    return read.of === `${chainId}:${hashes}` ? read : { status: "pending" };
}

function ProcessFinancials({ processId, orders }: { processId: string; orders: Order[] }) {
    const fees = useOrderFeesPaid(orders);
    const statements = fees.status === "pending"
        ? []
        : projectAllFinancialStatements(fees.status === "read" ? withOrderFees(orders, fees.value.byOrder) : orders, processId).map(statementsDocument);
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
                    events. Each line traces to one or more on-chain events. An order fee, in ETH, is
                    read from the transaction that committed the order and counted to the account that paid it. Not an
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
            ) : fees.status === "pending" ? (
                <p className="text-sm text-ink-muted" data-testid="financials-fees-loading">Loading…</p>
            ) : (
                <>
                    {fees.status === "failed" && (
                        <NetworkReadFailedNotice what="the order fees the commits paid" testId="financials-fees-read-failed" />
                    )}
                    {fees.status === "read" && fees.value.missing.length > 0 && (
                        <ul className="text-xs text-ink-muted space-y-1" data-testid="financials-fees-unread">
                            {fees.value.missing.map((m) => (
                                <li key={`${m.part}-${m.reason}`}>{m.part}: {m.reason}.</li>
                            ))}
                        </ul>
                    )}
                    {statements.map((document, i) => (
                        <DocumentView key={`${document.genre}-${i}`} document={document} backing={STATEMENT_BACKING} />
                    ))}
                </>
            )}
        </div>
    );
}
