/**
 * Generic document engine — recognizable trade documents (invoice, bill of
 * lading, packing list, …) as DECLARED layouts over committed leaves, produced
 * by ONE generic projector and rendered by ONE generic renderer.
 *
 * This is the open-world answer to "we need documents": a document is not a
 * hand-rolled genre (a `projectInvoice` + a bespoke PDF page) but a COMPOSITION —
 * a declared layout that says which committed leaves/kernel facts to present
 * and how. A new genre is a new `DocumentLayout` (data), zero engine or renderer
 * code. Every reference resolves through a mark a clause's spec declares in its
 * `block` (a document section, a route, priced lines), never by clause id and
 * never by a field's name, so a layout projects identically over an assembly
 * this codebase has never seen.
 *
 * The layouts are a hardcoded array in `documentLayouts.ts`. Per maintainer
 * decision they stay there — NO on-chain document registry at this
 * time. The engine only knows layouts + committed data, so this is open-world
 * regardless: no layout carries clause-specific knowledge.
 */

import { calculateResolution, readPricedLines } from "@figaro-protocol/sdk";
import type { Agreement } from "@figaro-protocol/sdk";
import type { Order } from "@/lib/core/store";
import { OrderState } from "@/lib/core/store";
import { clauseDocumentPart, clauseEndpoints, specSource } from "@/lib/shared/clauseSpecSource";
import { ZERO_ADDRESS, hexEqual } from "@/lib/shared/evm";
import { topologyFollows } from "@/lib/semantic/processTopology";
import type { PartyRole } from "@/lib/core/walletProcessQueries";

// ── Layout DSL (declared data) ───────────────────────────────────────────────

/** A value drawn from the committed data — resolved by the engine, never
 *  naming a clause or a field (leaves are found by the marks their specs
 *  declare) — the layout DSL vocabulary a document layout is written against. */
export type ValueRef =
    | { const: string }
    | { orderHash: true }
    | { party: PartyRole }
    | { followedSellers: true }                           // the sellers of the orders this order follows (topology)
    | { payment: true }                                   // smallest-unit amount (exact + verifiable)
    | { currency: true }                                  // the commitment's token, from its OrderCommitted event
    | { resolvedDate: true }                              // ISO date of resolution, or "—"
    | { routeEnd: "from" | "to" }                         // the route's origin or destination a spec marks (`block.checkout.endpoints`)
    | { lineItemNames: true }                             // the priced lines a spec marks → names joined
    | { sumPayments: true };                              // Σ payment over the unit's orders

/** When a document applies — a declarative predicate over the committed data. */
export type Predicate =
    | { always: true }
    | { hasPart: string }            // some committed leaf's spec declares this document section (`block.runtime.documentPart`)
    | { hasRoute: true }                // some committed leaf's spec marks a route (`block.checkout.endpoints`)
    | { hasPricedLines: true }          // some committed leaf's spec marks priced lines (`block.checkout.pricedLines`)
    | { followsAnOrder: true }          // the committed topology names a parent order
    | { all: readonly Predicate[] };    // every one of these holds

/** A header/line row: label → value reference. */
export interface DocumentRow { label: string; ref: ValueRef }

export interface DocumentLayout {
    /** Genre id, e.g. "commercial-invoice", "bill-of-lading". */
    genre: string;
    /** Human title, e.g. "Commercial invoice (EN 16931-1:2017 core)". */
    title: string;
    /** One document per order, or one per seller (the process's orders grouped by seller). */
    scope: "order" | "seller";
    /** When this document is emitted. */
    appliesWhen: Predicate;
    /** Header rows: label → value reference (resolved against the unit's primary order). */
    header: readonly DocumentRow[];
    /** Optional repeating lines — one row per order in the unit — with an optional total. */
    lines?: { fields: readonly DocumentRow[]; total?: DocumentRow };
    /** Optional whole-leaf parts, each rendered generically (every field of the leaf
     *  whose spec declares `part` as its `block.runtime.documentPart`). This is
     *  how a BoL surfaces cargo / freight-class / mode. */
    leafParts?: readonly { label: string; part: string }[];
    /** Optional footer note (constant). */
    note?: string;
}

// ── Rendered output (what the generic renderer consumes) ───────────────────────

export interface RenderedDocument {
    genre: string;
    title: string;
    header: { label: string; value: string }[];
    lines?: { columns: string[]; rows: string[][]; total?: { label: string; value: string } };
    leafParts?: { label: string; entries: { key: string; value: string }[] }[];
    /** Optional legend: what each label the document emits means. */
    legend?: { key: string; description: string }[];
    note?: string;
}

// ── Resolution ─────────────────────────────────────────────────────────────────

/** A committed clause's data, found by the document section its spec
 *  declares — never by clause id, never by a field's name. */
function leafByPart(agreement: Agreement | undefined, part: string): Record<string, unknown> | undefined {
    const clauseEntry = agreement?.clauses.find((s) => clauseDocumentPart(s.clause) === part);
    return clauseEntry?.data as Record<string, unknown> | undefined;
}

/** The committed value of one end of the route the first clause that marks a
 *  route holds (`block.checkout.endpoints`), or "". */
function routeEnd(agreement: Agreement | undefined, end: "from" | "to"): string {
    for (const s of agreement?.clauses ?? []) {
        const mark = clauseEndpoints(s.clause);
        if (!mark) continue;
        const v = (s.data as Record<string, unknown> | undefined)?.[mark[end]];
        return v === undefined || v === null ? "" : String(v);
    }
    return "";
}

/** A "unit" a document is scoped to: its primary order/agreement (for header +
 *  leaf parts) and the full order list (for lines + totals). */
interface Unit {
    primary: Order;
    agreement: Agreement | undefined;
    orders: readonly Order[];
    /** Every order of the process — what a topology edge resolves against. */
    processOrders: readonly Order[];
    agreements: ReadonlyMap<string, Agreement>;
}

function agreementOf(order: Order, agreements: ReadonlyMap<string, Agreement>): Agreement | undefined {
    return order.checkoutHash ? agreements.get(order.checkoutHash) : undefined;
}

function resolve(ref: ValueRef, order: Order, unit: Unit): string {
    if ("const" in ref) return ref.const;
    if ("orderHash" in ref) return order.orderHash;
    if ("party" in ref) return ref.party === "seller" ? order.seller : order.buyer;
    if ("followedSellers" in ref) {
        // The parent orders the committed topology names, found among the
        // process's orders; an edge to an order not read resolves to nothing.
        const parents = topologyFollows(agreementOf(order, unit.agreements)) ?? [];
        const sellers = parents
            .map((parent) => unit.processOrders.find((o) => hexEqual(o.orderHash, parent))?.seller)
            .filter((s): s is string => !!s);
        return [...new Set(sellers)].join(", ");
    }
    if ("payment" in ref) return order.payment.toString();
    if ("currency" in ref) return order.token ?? "";
    if ("resolvedDate" in ref) {
        return order.state === OrderState.Resolved && order.resolvedAt !== undefined
            ? new Date(order.resolvedAt * 1000).toISOString().slice(0, 10)
            : "—";
    }
    if ("routeEnd" in ref) return routeEnd(agreementOf(order, unit.agreements), ref.routeEnd);
    if ("lineItemNames" in ref) {
        // Read through each spec's priced-lines mark, never a field name.
        const agreement = agreementOf(order, unit.agreements);
        const lines = agreement ? readPricedLines(agreement.clauses, specSource()).flatMap((c) => c.lines) : [];
        return lines
            .map((li) => (li.quantity !== undefined && li.quantity > 1n ? `${li.name} ×${li.quantity}` : li.name))
            .filter(Boolean)
            .join(", ");
    }
    if ("sumPayments" in ref) return unit.orders.reduce((s, o) => s + o.payment, 0n).toString();
    return "";
}

function appliesTo(pred: Predicate, agreement: Agreement | undefined): boolean {
    if (!agreement) return false;
    if ("always" in pred) return true;
    if ("hasPart" in pred) return agreement.clauses.some((s) => clauseDocumentPart(s.clause) === pred.hasPart);
    if ("hasRoute" in pred) return agreement.clauses.some((s) => clauseEndpoints(s.clause) !== undefined);
    if ("hasPricedLines" in pred) return readPricedLines(agreement.clauses, specSource()).length > 0;
    if ("followsAnOrder" in pred) return (topologyFollows(agreement) ?? []).length > 0;
    return pred.all.every((p) => appliesTo(p, agreement));
}

function render(layout: DocumentLayout, unit: Unit): RenderedDocument {
    const header = layout.header.map((r) => ({ label: r.label, value: resolve(r.ref, unit.primary, unit) }));
    const doc: RenderedDocument = { genre: layout.genre, title: layout.title, header };
    if (layout.lines) {
        const columns = layout.lines.fields.map((f) => f.label);
        const rows = unit.orders.map((o) => layout.lines!.fields.map((f) => resolve(f.ref, o, unit)));
        const total = layout.lines.total
            ? { label: layout.lines.total.label, value: resolve(layout.lines.total.ref, unit.primary, unit) }
            : undefined;
        doc.lines = { columns, rows, ...(total && { total }) };
    }
    if (layout.leafParts) {
        doc.leafParts = layout.leafParts
            .map((s) => ({ label: s.label, data: leafByPart(unit.agreement, s.part) }))
            .filter((s): s is { label: string; data: Record<string, unknown> } => s.data !== undefined)
            .map((s) => ({ label: s.label, entries: Object.entries(s.data).map(([key, v]) => ({ key, value: String(v) })) }));
    }
    if (layout.note) doc.note = layout.note;
    return doc;
}

/**
 * Project every applicable document for a process from its committed data.
 * `orders` are the process's orders; `agreements` maps checkoutHash → agreement.
 * Order-scoped layouts emit one document per matching order; seller-scoped emit
 * one per seller (orders grouped by seller). Layouts are applied in catalog
 * order; genres are added by adding a layout, never engine code.
 */
export function projectDocuments(
    layouts: readonly DocumentLayout[],
    orders: readonly Order[],
    agreements: ReadonlyMap<string, Agreement>,
): RenderedDocument[] {
    const out: RenderedDocument[] = [];
    for (const layout of layouts) {
        if (layout.scope === "order") {
            for (const order of orders) {
                const agreement = agreementOf(order, agreements);
                if (appliesTo(layout.appliesWhen, agreement)) {
                    out.push(render(layout, { primary: order, agreement, orders: [order], processOrders: orders, agreements }));
                }
            }
        } else {
            const bySeller = new Map<string, Order[]>();
            for (const o of orders) {
                const g = bySeller.get(o.seller);
                if (g) g.push(o); else bySeller.set(o.seller, [o]);
            }
            for (const group of bySeller.values()) {
                const primary = group[0];
                const agreement = agreementOf(primary, agreements);
                if (appliesTo(layout.appliesWhen, agreement)) {
                    out.push(render(layout, { primary, agreement, orders: group, processOrders: orders, agreements }));
                }
            }
        }
    }
    return out;
}

// ── Financial statements as DOCUMENTS ──────────────────────────────────────────
// The balance sheet, the income statement and the cash flow, derived from commit
// and resolve alone, are documents too: they emit the same RenderedDocument shape
// the invoice and the bill of lading use, and the one generic renderer draws them.
// The per-order line detail is the invoice document; the statements carry none.
// Amounts are kept per token, never summed across tokens. The bonds are read from
// the order and what resolution pays from the SDK's calculateResolution, so the
// Core's arithmetic is never written a second time here.

/**
 * What every label the financial statements emit means: the row keys of each
 * statement and the cash-flow kinds. The projection writes its labels from this
 * map's keys (`FinancialStatementLabel`), so a label without a legend entry does
 * not type-check. P is an order's payment, G its running total; Σ sums over the
 * orders in scope.
 */
export const FINANCIAL_STATEMENT_LEGEND = {
    "Balance held (Σ2P + Σ2G)": "The tokens the Core holds for this process's open orders: the buyer's bonds and the sellers' bonds, summed. It equals the claims against it at every block, so the process carries no equity.",
    "Buyer's claim (Σ2P)": "The buyer's bonds on open orders: twice each payment, summed. At resolution P of each is paid to the order's seller and the other P is refunded to the buyer.",
    "Sellers' claims (Σ2G)": "The sellers' bonds on open orders: twice each order's running total, summed. Each is refunded whole at resolution.",
    "Payment payable to sellers": "Payments that have passed from the buyer's claim to a seller and are not yet paid. A payment passes at resolution and is paid in the same transaction, so this stands at zero at every block.",
    "Own bonds held by the Core (Σ2G)": "This seller's bonds on its open orders: twice each order's running total, summed. They remain the seller's own and are refunded whole at resolution.",
    "Payments received (ΣP resolved)": "The payments of this seller's resolved orders, received at resolution. The mechanism counts them as received; whether they are revenue is decided in the seller's own accounts.",
    "commit-buyer-deposit": "Cash flow: the buyer's bond moving into the Core at commit (2P).",
    "commit-seller-deposit": "Cash flow: the seller's bond moving into the Core at commit (2G).",
    "resolve-buyer-refund": "Cash flow: the buyer's bond refunded at resolution, less the payment (2P − P).",
    "resolve-seller-payout": "Cash flow: the seller's bond refunded whole at resolution, plus the payment (2G + P).",
} as const satisfies Record<string, string>;

/** A label the financial statements emit — a key of `FINANCIAL_STATEMENT_LEGEND`. */
type FinancialStatementLabel = keyof typeof FINANCIAL_STATEMENT_LEGEND;

const statementRow = (key: FinancialStatementLabel, value: bigint) => ({ key, value: value.toString() });

interface CurrencyAgg {
    /** Σ2P over open orders. */
    buyerBonds: bigint;
    /** Σ2G over open orders. */
    sellerBonds: bigint;
    /** ΣP over resolved orders. */
    paymentsResolved: bigint;
}

type CashFlowRow = [FinancialStatementLabel, string, string, string];

/**
 * The financial statements for a set of orders, as one "Financial statements"
 * document (RenderedDocument). Pure.
 *
 * `scope` "process" is the process's own ledger: the balance the Core holds for
 * its open orders against the buyer's and the sellers' claims, and the payment
 * payable to the sellers. The balance held equals the claims at every block, so
 * it carries no equity row and no income statement. Its cash flow has every leg.
 *
 * `scope` "seller" is one seller's own position in the process: its bonds the
 * Core holds and the payments it received at resolution. Its cash flow has only
 * that seller's legs; the buyer's bonds are the buyer's and appear in no seller's
 * statement.
 */
export function projectFinancialStatements(
    orders: readonly Order[],
    scope: "seller" | "process",
    scopeId: string,
): RenderedDocument {
    const byCurrency = new Map<string, CurrencyAgg>();
    const cashFlow: CashFlowRow[] = [];
    const agg = (c: string): CurrencyAgg => {
        let a = byCurrency.get(c);
        if (!a) {
            a = { buyerBonds: 0n, sellerBonds: 0n, paymentsResolved: 0n };
            byCurrency.set(c, a);
        }
        return a;
    };
    const process = scope === "process";
    for (const o of orders) {
        const a = agg((o.token ?? ZERO_ADDRESS).toLowerCase());
        if (o.state === OrderState.Active) {
            a.buyerBonds += o.buyerBond;    // 2P
            a.sellerBonds += o.sellerBond;  // 2G
        }
        if (process) cashFlow.push(["commit-buyer-deposit", o.orderHash, o.buyer, o.buyerBond.toString()]);
        cashFlow.push(["commit-seller-deposit", o.orderHash, o.seller, o.sellerBond.toString()]);
        if (o.state === OrderState.Resolved) {
            a.paymentsResolved += o.payment;
            const s = calculateResolution(o.payment, o.sellerBond, o.buyerBond);
            if (process) cashFlow.push(["resolve-buyer-refund", o.orderHash, o.buyer, s.buyerPayout.toString()]);
            cashFlow.push(["resolve-seller-payout", o.orderHash, o.seller, s.sellerPayout.toString()]);
        }
    }
    const leafParts: { label: string; entries: { key: string; value: string }[] }[] = [];
    for (const [c, a] of byCurrency) {
        if (process) {
            leafParts.push({ label: `Balance sheet · ${c}`, entries: [
                statementRow("Balance held (Σ2P + Σ2G)", a.buyerBonds + a.sellerBonds),
                statementRow("Buyer's claim (Σ2P)", a.buyerBonds),
                statementRow("Sellers' claims (Σ2G)", a.sellerBonds),
                // Resolution moves a payment from the buyer's claim to its seller
                // and pays it in one transaction, so no block holds one payable.
                statementRow("Payment payable to sellers", 0n),
            ] });
        } else {
            leafParts.push({ label: `Balance sheet · ${c}`, entries: [
                statementRow("Own bonds held by the Core (Σ2G)", a.sellerBonds),
            ] });
            leafParts.push({ label: `Income statement · ${c}`, entries: [
                statementRow("Payments received (ΣP resolved)", a.paymentsResolved),
            ] });
        }
    }
    // The legend explains exactly the labels this document emits, in the map's order.
    const emitted = new Set<string>([
        ...leafParts.flatMap((s) => s.entries.map((e) => e.key)),
        ...cashFlow.map((row) => row[0]),
    ]);
    const legend = (Object.keys(FINANCIAL_STATEMENT_LEGEND) as FinancialStatementLabel[])
        .filter((key) => emitted.has(key))
        .map((key) => ({ key, description: FINANCIAL_STATEMENT_LEGEND[key] }));
    return {
        genre: `financial-statements-${scope}`,
        title: process ? "Financial statements · consolidated" : "Financial statements · individual",
        header: [
            { label: "Scope", value: process ? "process (consolidated)" : "seller" },
            { label: process ? "Process" : "Seller", value: scopeId },
        ],
        ...(cashFlow.length > 0 && { lines: { columns: ["kind", "order", "party", "amount"], rows: cashFlow } }),
        leafParts,
        ...(legend.length > 0 && { legend }),
        note: process
            ? "Projected from the on-chain commit and resolve events. The balance held equals the buyer's and the sellers' claims at every block, so the process carries no equity and has no income of its own; after resolution every balance stands at zero. Amounts in the token's smallest unit."
            : "Projected from the on-chain commit and resolve events of this seller's orders. Its bonds stay its own while the Core holds them; the payment is received at resolution. Amounts in the token's smallest unit.",
    };
}

/**
 * One financial-statements document per seller (individual) plus one for the
 * process (consolidated).
 */
export function projectAllFinancialStatements(orders: readonly Order[], processId: string): RenderedDocument[] {
    const bySeller = new Map<string, Order[]>();
    for (const o of orders) {
        const g = bySeller.get(o.seller);
        if (g) g.push(o); else bySeller.set(o.seller, [o]);
    }
    const perSeller = Array.from(bySeller, ([seller, sellerOrders]) => projectFinancialStatements(sellerOrders, "seller", seller));
    return [...perSeller, projectFinancialStatements(orders, "process", processId)];
}
