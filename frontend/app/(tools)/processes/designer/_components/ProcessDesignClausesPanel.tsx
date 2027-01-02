"use client";

/**
 * ProcessDesignClausesPanel — the PROCESS-DESIGN-LEVEL composition surface:
 * every registered clause declaring `design.scope: "process-design"`
 * (a term of the composition itself — a denomination pin, a dispute forum),
 * read live from the list of keys under the clause kind, a checkbox each, composed ONCE for the
 * whole design. Field editors render exactly for `design.fills` — the same
 * rule as the per-order drawer. The drawer excludes these clauses; this panel
 * offers only these — the two surfaces partition the registry by declared
 * scope, so a duplicate is structurally impossible on this canvas (and
 * `buildProcessDesign` re-verifies at draft/publish for imported or
 * hand-written compositions).
 *
 * At checkout every process-design-scoped clause folds into EVERY agreement, so
 * every party signs it — stated in the panel copy for the designer.
 *
 * Read-only surfaces (the review and `/view`) also pass the composition: its
 * root and, per agreement, the registered agreement it binds — rendered
 * above the terms, since the root is the hash over both.
 *
 * Testids: `process-design-clauses-panel`, `process-design-clauses-clause-<clauseKey>`,
 * `process-design-clauses-field-<clauseKey>-<field>`, `process-design-composition`,
 * `process-design-composition-root`, `process-design-composition-entry-<index>`.
 */

import { useMemo } from "react";
import { useAllRegisteredClauses } from "@/lib/registries/useClauseRegistry";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import {
    clauseDesignFills,
    clauseIsProcessDesignScoped,
    getClauseSpec,
    isLiveRegistration,
    listKnownClauses,
} from "@/lib/shared/clauseSpecSource";
import { FieldControl } from "@/components/runtime/FieldControl";
import { ChoiceRow } from "@/components/ui/ChoiceRow";
import { truncateHex } from "@/lib/shared/formatHex";
import { presentValue } from "@/lib/shared/networkRead";

/** Which agreement an order of a design binds, by its key. */
export function OrderAgreement({ index, agreementHash }: { index: number; agreementHash: `0x${string}` }) {
    return (
        <>
            Order {index + 1}:{" "}
            <span className="font-mono" title={agreementHash}>{truncateHex(agreementHash, { head: 10, tail: 6 })}</span>
        </>
    );
}

/** The process design hash and each agreement's agreement hash. */
function CompositionAgreements({ composition }: { composition: { processDesignHash: `0x${string}`; agreementHashes: readonly `0x${string}`[] } }) {
    return (
        <section data-testid="process-design-composition" className="border border-default rounded bg-paper p-3 space-y-2">
            <p className="text-xs font-semibold text-ink-body">Composition</p>
            <p className="text-xs text-ink-muted leading-relaxed">
                The root is the process design key in the list of keys: the merkle root over the agreements, each
                binding one registered agreement by its agreement registry key, and the process design terms.
            </p>
            <p className="font-mono text-[10px] text-ink-body break-all" data-testid="process-design-composition-root" title={composition.processDesignHash}>
                {composition.processDesignHash}
            </p>
            <ul className="space-y-0.5">
                {composition.agreementHashes.map((agreementHash, index) => (
                    <li
                        key={`${index}-${agreementHash}`}
                        className="text-[11px] text-ink-body"
                        data-testid={`process-design-composition-entry-${index}`}
                        data-agreement-hash={agreementHash}
                    >
                        <OrderAgreement index={index} agreementHash={agreementHash} />
                    </li>
                ))}
            </ul>
        </section>
    );
}

export function ProcessDesignClausesPanel({
    values,
    onToggleClause,
    onSetClauseField,
    readOnly = false,
    composition,
}: {
    /** clause key → composed values (design.fills only; `{}` = selected). */
    values: Record<string, Record<string, unknown>>;
    onToggleClause: (clauseKey: string, next: boolean) => void;
    onSetClauseField: (clauseKey: string, field: string, value: unknown) => void;
    readOnly?: boolean;
    /** The process design hash and each agreement's agreement hash, in
     *  process design order — shown by the read-only surfaces. */
    composition?: { processDesignHash: `0x${string}`; agreementHashes: readonly `0x${string}`[] };
}) {
    const { read: registeredRead } = useAllRegisteredClauses();
    const registered = presentValue(registeredRead);
    const { version: specsVersion } = useClauseSpecs();

    // Live registry ∩ loaded specs, filtered to process design scope — derived,
    // never a roster; a never-seen process-design-scoped clause appears here with
    // zero code change. Withdrawn stakes de-surface exactly as in the drawer.
    const processDesignClauses = useMemo(() => {
        const live = new Set(
            (registered ?? []).filter(isLiveRegistration).map((e) => e.clauseKey.toLowerCase()),
        );
        return listKnownClauses().filter(
            (c) => live.has(c.clauseKey.toLowerCase()) && clauseIsProcessDesignScoped(c.clauseKey),
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [registered, specsVersion]);

    const entries = composition ? <CompositionAgreements composition={composition} /> : null;
    if (processDesignClauses.length === 0) return entries;

    return (
        <>
        {entries}
        <section data-testid="process-design-clauses-panel" className="border border-default rounded bg-paper p-3 space-y-2">
            <p className="text-xs font-semibold text-ink-body">Process design terms</p>
            <p className="text-xs text-ink-muted leading-relaxed">
                Terms of the whole composition — composed once here, carried in the
                process design&rsquo;s identity, and folded into <strong>every</strong> agreement at
                checkout so every party signs them.
            </p>
            {processDesignClauses.map(({ clauseKey }) => {
                const spec = getClauseSpec(clauseKey);
                if (!spec) return null;
                // A term is one key: checked when the composition holds it.
                const selected = clauseKey in values;
                const fills = clauseDesignFills(clauseKey);
                return (
                    <div key={clauseKey} className="space-y-1.5">
                        <ChoiceRow
                            type="checkbox"
                            testId={`process-design-clauses-clause-${clauseKey}`}
                            checked={selected}
                            disabled={readOnly}
                            onChange={(e) => onToggleClause(clauseKey, e.target.checked)}
                            className="flex items-start gap-2 cursor-pointer"
                            inputClassName="mt-0.5"
                        >
                            <span className="text-sm text-ink-primary">
                                {spec.title}
                                <span className="ml-1 font-mono text-[10px] text-ink-muted" title={clauseKey}>v{spec.version}</span>
                            </span>
                        </ChoiceRow>
                        {selected && spec.fields
                            .filter((f) => fills.includes(f.name))
                            .map((field) => (
                                <div key={field.name} className="pl-6">
                                    <FieldControl
                                        field={field}
                                        value={values[clauseKey]?.[field.name]}
                                        onChange={(v) => onSetClauseField(clauseKey, field.name, v)}
                                        testId={`process-design-clauses-field-${clauseKey}-${field.name}`}
                                    />
                                </div>
                            ))}
                    </div>
                );
            })}
        </section>
        </>
    );
}
