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
 * never by a field's name, so a layout projects identically over a process design
 * this codebase has never seen.
 *
 * The layouts are a hardcoded array in `documentLayouts.ts`. Per maintainer
 * decision they stay there — NO on-chain document registry at this
 * time. The engine only knows layouts + committed data, so this is open-world
 * regardless: no layout carries clause-specific knowledge.
 */

import { isOrderOpen, readPricedLines } from "@figaro-protocol/sdk";
import type { FinancialStatements, StatementScope } from "@figaro-protocol/sdk/derive";
import type { Agreement } from "@figaro-protocol/sdk";
import type { Order } from "@/lib/core/store";
import { clauseDocumentPart, clauseEndpoints, specSource } from "@/lib/shared/clauseSpecSource";
import { hexEqual } from "@/lib/shared/evm";
import { committedFollows } from "@/lib/semantic/processTopology";
import type { PartyRole } from "@/lib/core/walletProcessQueries";
import { isoBlockTimestamp } from "@/lib/shared/formatTimestamp";

// ── Layout DSL (declared data) ───────────────────────────────────────────────

/** A value drawn from the committed data — resolved by the engine, never
 *  naming a clause or a field (leaves are found by the marks their specs
 *  declare) — the layout DSL vocabulary a document layout is written against. */
export type ValueRef =
    | { const: string }
    | { orderHash: true }
    | { party: PartyRole }
    | { partyTaxNumber: PartyRole }                       // the tax number the party's profile stated when the order was committed; the row is left out when it stated none
    | { followedSellers: true }                           // the sellers of the orders this order follows (topology)
    | { payment: true }                                   // smallest-unit amount (exact + verifiable)
    | { token: true }                                  // the commitment's token, from its OrderCommitted event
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
/** The tax number a party of an order stated in the profile in force when
 *  the order was committed, or undefined (`readPartyTaxNumbers`). */
export type TaxNumberOf = (order: Order, party: PartyRole) => string | undefined;

interface Unit {
    taxNumberOf?: TaxNumberOf;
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
    if ("partyTaxNumber" in ref) return unit.taxNumberOf?.(order, ref.partyTaxNumber) ?? "";
    if ("followedSellers" in ref) {
        // The parent orders the committed topology names, found among the
        // process's orders; an edge to an order not read resolves to nothing.
        const parents = committedFollows(order, agreementOf(order, unit.agreements)) ?? [];
        const sellers = parents
            .map((parent) => unit.processOrders.find((o) => hexEqual(o.orderHash, parent))?.seller)
            .filter((s): s is string => !!s);
        return [...new Set(sellers)].join(", ");
    }
    if ("payment" in ref) return order.payment.toString();
    if ("token" in ref) return order.token ?? "";
    if ("resolvedDate" in ref) {
        return !isOrderOpen(order) && order.resolvedAt !== undefined
            ? isoBlockTimestamp(order.resolvedAt).slice(0, 10)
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

function appliesTo(pred: Predicate, order: Order, agreement: Agreement | undefined): boolean {
    if (!agreement) return false;
    if ("always" in pred) return true;
    if ("hasPart" in pred) return agreement.clauses.some((s) => clauseDocumentPart(s.clause) === pred.hasPart);
    if ("hasRoute" in pred) return agreement.clauses.some((s) => clauseEndpoints(s.clause) !== undefined);
    if ("hasPricedLines" in pred) return readPricedLines(agreement.clauses, specSource()).length > 0;
    if ("followsAnOrder" in pred) return (committedFollows(order, agreement) ?? []).length > 0;
    return pred.all.every((p) => appliesTo(p, order, agreement));
}

function render(layout: DocumentLayout, unit: Unit): RenderedDocument {
    // A party that stated no tax number has no such row: absence is shown
    // as absence, never as an empty identifier.
    const header = layout.header
        .map((r) => ({ label: r.label, value: resolve(r.ref, unit.primary, unit), optional: "partyTaxNumber" in r.ref }))
        .filter((r) => !r.optional || r.value !== "")
        .map(({ label, value }) => ({ label, value }));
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
 * `taxNumberOf` gives the tax number a party's profile stated when an order
 * was committed; without it no document names one.
 */
export function projectDocuments(
    layouts: readonly DocumentLayout[],
    orders: readonly Order[],
    agreements: ReadonlyMap<string, Agreement>,
    taxNumberOf?: TaxNumberOf,
): RenderedDocument[] {
    const out: RenderedDocument[] = [];
    for (const layout of layouts) {
        if (layout.scope === "order") {
            for (const order of orders) {
                const agreement = agreementOf(order, agreements);
                if (appliesTo(layout.appliesWhen, order, agreement)) {
                    out.push(render(layout, { primary: order, agreement, orders: [order], processOrders: orders, agreements, taxNumberOf }));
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
                if (appliesTo(layout.appliesWhen, primary, agreement)) {
                    out.push(render(layout, { primary, agreement, orders: group, processOrders: orders, agreements, taxNumberOf }));
                }
            }
        }
    }
    return out;
}

// ── Financial statements as DOCUMENTS ──────────────────────────────────────────
// The balance sheet, the income statement and the cash flow are derived by the
// SDK from commit and resolution alone (`projectFinancialStatements`,
// `@figaro-protocol/sdk/derive`), so a stranger's tool gets the same figures.
// Here they become documents: the same RenderedDocument shape the invoice and
// the bill of lading use, which the one generic renderer draws. The per-order
// line detail is the invoice document; the statements carry none.

const STATEMENT_TITLE: Record<StatementScope["kind"], string> = {
    process: "Financial statements · consolidated",
    seller: "Financial statements · individual",
    wallet: "Financial statements · wallet",
};

const STATEMENT_NOTE: Record<StatementScope["kind"], string> = {
    process: "Projected from the on-chain commit and resolve events. The balance held equals the buyer's and the sellers' claims at every block, so the process carries no equity and has no income of its own; after resolution every balance stands at zero. Amounts in the token's smallest unit.",
    seller: "Projected from the on-chain commit and resolve events of this seller's orders. Its bonds stay its own while the Core holds them; the payment is received at resolution. Amounts in the token's smallest unit.",
    wallet: "Projected from the on-chain commit and resolve events of every order this wallet holds a side of, in every process read. Its bonds stay its own while the Core holds them; a payment is paid or received at resolution. What a payment means in the wallet's own books is its accountant's judgment. Amounts in the token's smallest unit.",
};

/** The header row that names whose statements these are. */
function statementSubject(scope: StatementScope): { label: string; value: string } {
    if (scope.kind === "process") return { label: "Process", value: scope.processId };
    if (scope.kind === "seller") return { label: "Seller", value: scope.seller };
    return { label: "Wallet", value: scope.wallet };
}

/** What the note adds for the resolution events missing from the read, an
 *  order's own or its process's, and for the orders whose event carries
 *  other amounts than the Core's arithmetic; empty for none. */
function payoutNotes({ unread, payoutMismatches }: FinancialStatements): string {
    const orders = unread.filter((u) => u.orderHash !== undefined);
    const processes = unread.filter((u) => u.orderHash === undefined);
    const unreadProcesses = processes.length === 0 ? "" : ` This read was incomplete: ${processes.map((u) => `${u.part}: ${u.reason}`).join("; ")}. The OrderResolved event of one order proves every order of its process resolved.`;
    const missing = orders.length === 0 ? "" : ` This read was incomplete: the logs read do not hold the OrderResolved event of every order of a resolved process (${orders.map((u) => u.orderHash).join(", ")}). The Core resolves every order of a process together, so each counts as paid, by the Core's arithmetic.`;
    const other = payoutMismatches.length === 0 ? "" : ` The events of these orders carry other amounts than the Core's arithmetic gives: ${payoutMismatches.join(", ")}. The figures are the amounts the events carry.`;
    return missing + unreadProcesses + other;
}

/** The statements of one scope as one "Financial statements" document. Pure. */
export function statementsDocument(statements: FinancialStatements): RenderedDocument {
    const kind = statements.scope.kind;
    const leafParts: { label: string; entries: { key: string; value: string }[] }[] = [];
    for (const t of statements.byToken) {
        leafParts.push({ label: `Balance sheet · ${t.token}`, entries: t.balanceSheet.map((r) => ({ key: r.key, value: r.value.toString() })) });
        if (t.incomeStatement.length > 0) {
            leafParts.push({ label: `Income statement · ${t.token}`, entries: t.incomeStatement.map((r) => ({ key: r.key, value: r.value.toString() })) });
        }
    }
    if (statements.native.length > 0) {
        leafParts.push({ label: "Income statement · ETH", entries: statements.native.map((r) => ({ key: r.key, value: r.value.toString() })) });
    }
    const rows = statements.cashFlow.map((c) => [c.kind, c.orderHash, c.party, c.amount.toString()]);
    return {
        genre: `financial-statements-${kind}`,
        title: STATEMENT_TITLE[kind],
        header: [
            { label: "Scope", value: kind === "process" ? "process (consolidated)" : kind },
            statementSubject(statements.scope),
        ],
        ...(rows.length > 0 && { lines: { columns: ["kind", "order", "party", "amount"], rows } }),
        leafParts,
        ...(statements.legend.length > 0 && { legend: statements.legend }),
        note: STATEMENT_NOTE[kind] + payoutNotes(statements),
    };
}
