"use client";

/**
 * DocumentView — the ONE on-screen renderer for EVERY projected document.
 *
 * The on-screen twin of `pdfBundle.tsx`'s `DocumentPage`: it knows no genre.
 * It draws whatever the generic document engine produced — header rows, an
 * optional line table with a total, generic whole-leaf parts, an optional
 * legend of what each label means, a note.
 * Invoice, bill of lading, financial statements: all the same
 * `RenderedDocument` shape, all this one component. A new genre is a new
 * process design / projector in `lib/data/audit/` — this renderer never changes.
 */

import type { TruthBoundary } from "@figaro-protocol/sdk/derive";
import type { RenderedDocument } from "@/lib/data/audit/documentProjection";
import { RowBoundary } from "@/components/data/RowBoundary";

/** What backs every line and every entry of one document: the caller names it,
 *  since it knows what the document was projected from. */
export interface DocumentBacking {
    boundary: TruthBoundary;
    source: string;
}

/** The header rows of a document or of the page over several: label and value,
 *  two to a line where there is room. */
export function HeaderRows({ rows, className = "" }: {
    rows: readonly { label: string; value: string; testId?: string }[];
    className?: string;
}) {
    return (
        <dl className={`grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono text-ink-body ${className}`.trimEnd()}>
            {rows.map((r) => (
                <div key={r.label}>
                    <dt className="text-ink-muted">{r.label}</dt>
                    <dd className="break-all" data-testid={r.testId}>{r.value}</dd>
                </div>
            ))}
        </dl>
    );
}

export function DocumentView({ document, backing }: { document: RenderedDocument; backing: DocumentBacking }) {
    return (
        <section className="space-y-4" data-testid={`document-${document.genre}`}>
            <header className="space-y-1">
                <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-body">
                    {document.title}
                </h3>
                <HeaderRows rows={document.header} />
            </header>

            {document.leafParts?.map((s) => (
                <div key={s.label} className="bg-paper border border-default rounded-lg p-5 space-y-1">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-ink-body mb-3">
                        {s.label}
                    </h4>
                    {s.entries.map((e) => (
                        <div key={e.key} className="text-xs" data-testid="document-entry">
                            <div className="flex items-baseline justify-between gap-3">
                                <span className="text-ink-body">{e.key}</span>
                                <span className="font-mono text-ink-body">{e.value}</span>
                            </div>
                            <RowBoundary boundary={backing.boundary} source={backing.source} />
                        </div>
                    ))}
                </div>
            ))}

            {document.lines && (
                <div className="overflow-x-auto bg-paper border border-default rounded-lg">
                    <table className="w-full text-xs" data-testid={`document-lines-${document.genre}`}>
                        <thead className="bg-subtle text-ink-body">
                            <tr>
                                {document.lines.columns.map((c, i) => (
                                    <th
                                        key={c}
                                        className={`px-3 py-2 font-medium ${i === document.lines!.columns.length - 1 ? "text-right" : "text-left"}`}
                                    >
                                        {c}
                                    </th>
                                ))}
                                <th className="px-3 py-2 font-medium text-left">backed by</th>
                            </tr>
                        </thead>
                        <tbody>
                            {document.lines.rows.map((row, ri) => (
                                <tr key={ri} className="border-t border-default" data-testid="document-line">
                                    {row.map((cell, ci) => (
                                        <td
                                            key={ci}
                                            className={`px-3 py-2 font-mono ${ci === row.length - 1 ? "text-right" : "text-left"}`}
                                        >
                                            {cell || "—"}
                                        </td>
                                    ))}
                                    <td className="px-3 py-2 text-left">
                                        <RowBoundary boundary={backing.boundary} source={backing.source} />
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                        {document.lines.total && (
                            <tfoot>
                                <tr className="border-t border-default font-semibold">
                                    <td className="px-3 py-2" colSpan={Math.max(1, document.lines.columns.length - 1)}>
                                        {document.lines.total.label}
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono">{document.lines.total.value}</td>
                                    <td className="px-3 py-2 text-left">
                                        <RowBoundary boundary={backing.boundary} source={backing.source} />
                                    </td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                </div>
            )}

            {document.legend && document.legend.length > 0 && (
                <div className="space-y-1" data-testid={`document-legend-${document.genre}`}>
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-ink-body">
                        Legend
                    </h4>
                    <dl className="grid grid-cols-1 gap-2 text-xs text-ink-body max-w-2xl">
                        {document.legend.map((l) => (
                            <div key={l.key}>
                                <dt className="font-mono text-ink-muted">{l.key}</dt>
                                <dd>{l.description}</dd>
                            </div>
                        ))}
                    </dl>
                </div>
            )}

            {document.note && (
                <p className="text-[11px] text-ink-muted max-w-2xl">{document.note}</p>
            )}
        </section>
    );
}
