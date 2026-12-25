"use client";

/**
 * ClauseValuesEditor: the one editor of the clause values a member authors
 * ahead of any order, for whichever source fills them: an item of the catalog
 * (`OnboardingCatalogForm`) or the profile's standing declarations
 * (`ProfileClauseValues`). One group per clause, titled by its spec, holding a
 * spec-driven control for each field the caller's `fieldsOf` names. Nothing
 * here knows a clause by name.
 *
 * Optional throughout: a member fills what applies and leaves the rest blank,
 * so a field the spec requires of the ORDER carries no required mark here.
 *
 * The caller warms the clause specs (`useClauseSpecs`); a clause whose spec is
 * not loaded, or that has no field for this source, renders no group.
 *
 * Test ids: `<testIdPrefix>s` on the section, `<testIdPrefix>-<clauseKey>` on a
 * group, `<testIdPrefix>-<clauseKey>-<field>[-<option>]` on a control.
 */

import type { ReactNode } from "react";
import type { FieldSpec } from "@figaro-protocol/sdk/clauses";
import { FieldControl } from "@/components/runtime/FieldControl";
import { withFieldValue } from "@/lib/checkout/checkoutDerivations";
import { getClauseSpec } from "@/lib/shared/clauseSpecSource";

/** Clause key, then field name, then the value the member gave. */
export type ClauseValuesMap = Record<string, Record<string, unknown>>;

export function ClauseValuesEditor({
    clauses,
    fieldsOf,
    values,
    onChange,
    testIdPrefix,
    lead,
}: {
    clauses: readonly { clauseKey: string }[];
    /** The fields of one clause this source fills, in spec order. */
    fieldsOf: (clauseKey: string) => readonly FieldSpec[];
    values: ClauseValuesMap;
    /** The whole map with one field set, or without its clause once that clause holds nothing. */
    onChange: (next: ClauseValuesMap) => void;
    testIdPrefix: string;
    lead: ReactNode;
}) {
    if (clauses.length === 0) return null;
    return (
        <div className="space-y-4 border-t border-default pt-3" data-testid={`${testIdPrefix}s`}>
            <p className="text-xs text-ink-muted">{lead}</p>
            {clauses.map(({ clauseKey }) => {
                const spec = getClauseSpec(clauseKey);
                if (!spec) return null;
                const fields = fieldsOf(clauseKey);
                if (fields.length === 0) return null;
                const data = values[clauseKey] ?? {};
                const setField = (fieldName: string, next: unknown) => {
                    const nextData = withFieldValue(data, fieldName, next);
                    const nextMap = { ...values };
                    if (Object.keys(nextData).length) nextMap[clauseKey] = nextData;
                    else delete nextMap[clauseKey];
                    onChange(nextMap);
                };
                return (
                    <div key={clauseKey} className="space-y-2" data-testid={`${testIdPrefix}-${clauseKey}`}>
                        <p className="text-xs font-medium text-ink-body">{spec.title}</p>
                        {fields.map((field) => (
                            <FieldControl
                                key={field.name}
                                field={{ ...field, required: false }}
                                value={data[field.name]}
                                mode="runtime"
                                testId={`${testIdPrefix}-${clauseKey}-${field.name}`}
                                onChange={(next) => setField(field.name, next)}
                            />
                        ))}
                    </div>
                );
            })}
        </div>
    );
}
