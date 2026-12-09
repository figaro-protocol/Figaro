/**
 * FieldControl — renders ONE `FieldSpec` as an editable control.
 *
 * Spec-driven and clause-agnostic: it reads the field's `type` and renders the
 * matching control (enum → radios, array-of-enum → checkboxes, boolean →
 * checkbox, object → recursive sub-fields, scalar → text/number input). It knows
 * no clause and no interface — the same renderer drives a clause's content
 * `fields` at design time (the AgreementDrawer) and the inputs a party fills
 * now (a witness form, a catalog item, a profile value). One parser
 * (`parseFieldSpec`), one renderer.
 *
 * The one axis that differs between those two uses is the fill-vs-defer policy
 * for scalars, carried by `mode`:
 *
 *   - `"design"` (default) — the AgreementDrawer's policy, FULLY RULED:
 *     a REQUIRED field is a design-time TERM — scalars with no
 *     default fill inline, array-of-object renders its repeater (a consent
 *     clause's affixed documents). OPTIONAL fields are NEVER design-filled,
 *     and there is NO checkout clause-content surface (the old "provided at
 *     checkout" stub pointed at the ripped-out beta-tester consent ceremony —
 *     legacy, deleted): a value not filled here comes from its PRODUCING
 *     surface (catalog fold, derivation, spec default, companion routing)
 *     or stays absent.
 *   - `"runtime"` — the policy of a form the party fills now: every scalar
 *     (string / integer / bigint) is an input the party fills NOW. Nothing
 *     defers — these fields ARE the input.
 *
 * enum / array-of-enum / boolean / object render identically in both modes.
 *
 * `siblingFormatSource` opens ONE door through the design-mode default rule: a
 * required scalar whose VALUE drives a sibling's input format (the sibling
 * declares `formatFromField`) fills here even though it carries a default —
 * otherwise the party filling the sibling is held to the one value the default
 * names. An enum source needs no door: the enum branch below renders one radio
 * for each value the fetched spec's `values` lists, in both modes (the
 * reference figaro-geolocation spec's `geocodeStandard` is such an enum).
 *
 * What a control SAYS about itself is spec-read too: the label is the spec's own
 * `label` (the same one `describeClause` uses on the read side), a required
 * field carries a `required` marker, and a field that defers says WHY in the
 * spec's own terms — `optional` only ever appears on a field the spec marks
 * optional.
 *
 * A blinding field (`blinding: true`, a private set's random value) renders
 * nothing: tooling draws its value, so it is no one's input.
 *
 * Enum OPTIONS display through the spec's own `valueLabels` (`labelEnumValue`,
 * the same humanizer `describeClause` uses on the read side) — the raw token
 * remains the committed value, the testid, and the option's tooltip. A clause
 * whose spec declares no labels renders its raw tokens, unchanged.
 */

import { useLayoutEffect, useRef } from "react";
import type { FieldSpec } from "@figaro-protocol/sdk/clauses";
import { MAX_PATTERN_WORK, patternWorkExceeded, portablePatternSize, safeRegexTest } from "@figaro-protocol/sdk/clauses";
import { labelEnumValue } from "@/lib/shared/clauseSpecSource";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { getFieldFormatInput, type FormatPreset } from "@/components/runtime/fieldFormatInputs";
import { dispositionWithholds } from "@/components/runtime/fieldPublication";

export type FieldControlMode = "design" | "runtime";

/** The child-field editor an OBJECT value shares between the object branch
 *  and the repeater's items. Patches go through a latest-value ref so two
 *  SYNCHRONOUS patches COMPOSE — the content-anchor input emits its own value
 *  AND a companion (the pinned locator) in one tick; computing both from the
 *  same stale render closure would drop the first. Companion routing lives
 *  here: a derived value lands on the first sibling declaring its format.
 *  `enclosingPrivate` is true when this object, or a field enclosing it,
 *  declares "private": every child is then withheld with it. */
function ObjectEntryFields({
    fields,
    value,
    onValue,
    testIdBase,
    mode,
    enclosingPrivate,
}: {
    fields: readonly FieldSpec[];
    value: Record<string, unknown>;
    onValue: (next: Record<string, unknown>) => void;
    testIdBase: string;
    mode: FieldControlMode;
    enclosingPrivate: boolean;
}) {
    const latest = useRef(value);
    // Synced after each commit, before any event handler can call `patch`.
    useLayoutEffect(() => {
        latest.current = value;
    }, [value]);
    const patch = (name: string, next: unknown) => {
        const nextObj = { ...latest.current };
        if (next === undefined) delete nextObj[name];
        else nextObj[name] = next;
        latest.current = nextObj;
        onValue(nextObj);
    };
    const companionSibling = (format: string) => fields.find((f) => f.type === "string" && f.format === format);
    return (
        <>
            {fields.map((child) => (
                <FieldControl
                    key={child.name}
                    field={child}
                    value={value[child.name]}
                    onChange={(next) => patch(child.name, next)}
                    onCompanion={(format, next) => {
                        const sibling = companionSibling(format);
                        if (sibling) patch(sibling.name, next);
                    }}
                    companionWithheld={(format) => {
                        const sibling = companionSibling(format);
                        return sibling !== undefined && (enclosingPrivate || dispositionWithholds(sibling.disposition));
                    }}
                    testId={`${testIdBase}-${child.name}`}
                    mode={mode}
                    enclosingPrivate={enclosingPrivate}
                />
            ))}
        </>
    );
}

/** Spec-declared string constraints (pattern / minLength / maxLength), checked
 *  as the party types — display-only guidance so a violation surfaces at the
 *  keyboard, not first at the checkout sign gate. Enforcement stays off-chain validation. */
function scalarConstraintIssue(field: FieldSpec, raw: string): string | null {
    if (field.type !== "string" || raw === "") return null;
    if (field.minLength !== undefined && raw.length < field.minLength) {
        return `Must be at least ${field.minLength} characters.`;
    }
    if (field.maxLength !== undefined && raw.length > field.maxLength) {
        return `Must be at most ${field.maxLength} characters.`;
    }
    if (field.pattern) {
        // `field.pattern` comes from a permissionless clause spec, so it is
        // untrusted, and this runs on every keystroke: a backtracking engine
        // would hang the tab on a pattern such as `(a|a)*`. `safeRegexTest` matches in time linear in the value,
        // and gives the verdict the SDK's sign gate gives. A value too long for
        // its pattern's work budget is refused for its length, not its format.
        if (patternWorkExceeded(field.pattern, raw)) {
            const longest = Math.floor(MAX_PATTERN_WORK / (portablePatternSize(field.pattern) ?? 1));
            return `Too long to check against the spec's pattern: at most ${longest} characters.`;
        }
        if (!safeRegexTest(field.pattern, raw)) {
            return `Doesn't match the spec's required format (${field.pattern}).`;
        }
    }
    return null;
}

export function FieldControl({
    field,
    value,
    onChange,
    testId,
    hideLabel = false,
    mode = "design",
    onCompanion,
    companionWithheld,
    enclosingPrivate = false,
    resolvedFormat,
    siblingFormatSource = false,
    presets,
}: {
    field: FieldSpec;
    value: unknown;
    onChange: (next: unknown) => void;
    testId: string;
    /** Suppress the field's own name label when it duplicates a parent title
     *  (e.g. the `modality` field inside the "Modalities" clause). */
    hideLabel?: boolean;
    /** Fill-vs-defer policy for scalar fields — see the file header. */
    mode?: FieldControlMode;
    /** Companion routing (object contexts only): a format input that derives
     *  a SIBLING's value emits it keyed by the sibling's declared format —
     *  the enclosing object/repeater branch patches the first sibling field
     *  declaring that format. See `FieldFormatInputProps.onCompanion`. */
    onCompanion?: (format: string, next: string | undefined) => void;
    /** Whether the sibling a companion of this format lands on is withheld —
     *  see `FieldFormatInputProps.companionWithheld`. Object contexts only. */
    companionWithheld?: (format: string) => boolean;
    /** True when an enclosing object or array field declares "private": this
     *  value is then withheld with it. Set by the object and repeater
     *  branches; absent at a set's top level. */
    enclosingPrivate?: boolean;
    /** The VALUE-DRIVEN input format, when a field-list renderer resolved one
     *  from a sibling value (see `resolveInputFormat`). Overrides the field's
     *  static `format` for input dispatch only. Absent ⇒ the static `format`. */
    resolvedFormat?: string;
    /** Set when a SIBLING's input format follows this field's value (that
     *  sibling declares `formatFromField: <this field>`; see
     *  `isSiblingFormatSource`). Such a field fills HERE even when it carries a
     *  default — the party filling the sibling chooses the standard both are
     *  written in. */
    siblingFormatSource?: boolean;
    /** Values the surrounding surface offers the format input as one-click
     *  fills — see `FieldFormatInputProps.presets`. Ignored by the plain input. */
    presets?: ReadonlyArray<FormatPreset>;
}) {
    // A blinding field (`blinding: true`) is drawn by tooling when the data is
    // collected, never typed: no form, in any phase, offers an input for it.
    if (field.blinding === true) return null;
    // The spec's own display label (the same `label ?? name` fallback
    // `describeClause` uses on the read side), so a field reads identically
    // where it is FILLED and where it is later REPORTED.
    const labelText = field.label ?? field.name;
    const label = hideLabel ? null : (
        <span
            className={`text-xs text-ink-muted${field.description ? " cursor-help" : ""}`}
            title={field.description}
        >
            {labelText}
            {field.required && (
                <span
                    className="ml-1.5 text-[10px] uppercase tracking-wide text-ink-muted not-italic"
                    data-testid={`${testId}-required`}
                >
                    required
                </span>
            )}
        </span>
    );

    if (field.type === "enum") {
        const selected = typeof value === "string" ? value : undefined;
        return (
            <div data-testid={`${testId}-group`}>
                {label && <div className="mb-1">{label}</div>}
                <div className="space-y-1">
                    {field.values.map((opt) => (
                        <label key={opt} className="flex items-center gap-2 text-xs text-ink-body cursor-pointer">
                            {/* Raw: a radio, which the Input primitive does not model. */}
                            <input
                                type="radio"
                                name={testId}
                                checked={selected === opt}
                                onChange={() => onChange(opt)}
                                data-testid={`${testId}-${opt}`}
                                className="accent-accent"
                            />
                            {/* The spec's own `valueLabels` is the display text;
                                the raw token stays the value, the testid, and the
                                tooltip. Same `labelEnumValue` the READ surfaces
                                use (describeClause → the canvas node chips), so a
                                choice reads identically where it is MADE and where
                                it is REPORTED. Unlabeled ⇒ the raw token. */}
                            <span title={opt}>{labelEnumValue(field, opt)}</span>
                        </label>
                    ))}
                </div>
            </div>
        );
    }

    // array-of-object → REPEATER. The spec models a LIST of structured entries
    // (a consent clause's affixed documents); each item renders its child
    // fields recursively — one parser, one renderer, no per-clause shape.
    // Fill-vs-defer follows the scalar rule: a REQUIRED object-array is a
    // design-time term (fixed content is what makes the composition
    // content-addressed); an optional one stays unset. Runtime
    // mode always fills. Companion routing is per ITEM: a format input that
    // derives a sibling value (the content-anchor input pinning an artifact
    // and emitting its locator) patches the first sibling field in the SAME
    // item declaring that format.
    if (field.type === "array" && field.items.type === "object"
        && (mode === "runtime" || field.required)) {
        const items = field.items;
        const arr = Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
        return (
            <div data-testid={`${testId}-group`}>
                {label && <div className="mb-1">{label}</div>}
                <div className="space-y-2">
                    {arr.map((item, i) => (
                        <div
                            key={i}
                            className="space-y-2 rounded border border-default p-2"
                            data-testid={`${testId}-item-${i}`}
                        >
                            <ObjectEntryFields
                                fields={items.fields}
                                value={item}
                                onValue={(nextItem) => onChange(arr.map((it, j) => (j === i ? nextItem : it)))}
                                testIdBase={`${testId}-${i}`}
                                enclosingPrivate={enclosingPrivate
                                    || dispositionWithholds(field.disposition)
                                    || dispositionWithholds(items.disposition)}
                                // A written entry is written WHOLE: its
                                // children never defer (the item exists
                                // because the designer is filling it now).
                                mode="runtime"
                            />
                            <div className="flex justify-end">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="compact"
                                    onClick={() => onChange(arr.filter((_item, j) => j !== i))}
                                    data-testid={`${testId}-item-${i}-remove`}
                                    className="text-[11px] px-2 py-1 rounded border-default text-ink-body hover:bg-paper hover:border-default-strong"
                                >
                                    Remove
                                </Button>
                            </div>
                        </div>
                    ))}
                    <Button
                        type="button"
                        variant="outline"
                        size="compact"
                        onClick={() => onChange([...arr, {}])}
                        data-testid={`${testId}-add`}
                        className="self-start text-[11px] px-2 py-1 rounded border-default text-ink-body hover:bg-paper hover:border-default-strong"
                    >
                        Add {field.name} entry
                    </Button>
                </div>
            </div>
        );
    }

    // array-of-enum → MULTI-select. The spec models a SET (the values a merchant
    // OFFERS — proximity bands, hand-off locations),
    // narrowed to one at checkout by the party that fills it. Design-time
    // composition declares the whole set; stored as the array the field expects.
    if (field.type === "array" && field.items.type === "enum") {
        const arr = Array.isArray(value) ? (value as string[]) : [];
        const items = field.items;
        const options = items.values;
        return (
            <div data-testid={`${testId}-group`}>
                {label && <div className="mb-1">{label}</div>}
                <div className="space-y-1">
                    {options.map((opt) => (
                        <label key={opt} className="flex items-center gap-2 text-xs text-ink-body cursor-pointer">
                            {/* Raw: a checkbox, which the Input primitive does not model. */}
                            <input
                                type="checkbox"
                                checked={arr.includes(opt)}
                                onChange={() =>
                                    onChange(arr.includes(opt) ? arr.filter((x) => x !== opt) : [...arr, opt])
                                }
                                data-testid={`${testId}-${opt}`}
                                className="accent-accent"
                            />
                            <span title={opt}>{labelEnumValue(items, opt)}</span>
                        </label>
                    ))}
                </div>
            </div>
        );
    }

    if (field.type === "boolean") {
        return (
            <label className="flex items-center gap-2 text-xs text-ink-body cursor-pointer">
                {/* Raw: a checkbox, which the Input primitive does not model. */}
                <input
                    type="checkbox"
                    checked={value === true}
                    onChange={(e) => onChange(e.target.checked ? true : undefined)}
                    data-testid={testId}
                    className="accent-accent"
                />
                <span>{field.name}</span>
            </label>
        );
    }

    // An object field is a sub-clause: render its child fields recursively,
    // reading the tree from the spec (never hardcoded). This is how delivery's
    // coordination + handoff sub-clauses, and handoff's proximity, surface.
    if (field.type === "object") {
        const obj =
            value && typeof value === "object" && !Array.isArray(value)
                ? (value as Record<string, unknown>)
                : {};
        return (
            <div data-testid={`${testId}-object`}>
                {label && <div className="mb-1">{label}</div>}
                <div className="space-y-2 border-l border-default pl-3">
                    <ObjectEntryFields
                        fields={field.fields}
                        value={obj}
                        onValue={(nextObj) => onChange(Object.keys(nextObj).length ? nextObj : undefined)}
                        testIdBase={testId}
                        mode={mode}
                        enclosingPrivate={enclosingPrivate || dispositionWithholds(field.disposition)}
                    />
                </div>
            </div>
        );
    }

    // Scalar fill-vs-defer, by mode. In "runtime" every scalar (string / integer
    // / bigint) is filled now — these fields ARE the runtime input. In "design"
    // only a REQUIRED scalar with NO default is captured (a commitment the
    // agreement build would otherwise drop; string → text, integer → number);
    // bigint and everything optional/defaulted defers to checkout below. bigint
    // uses a text input either way — its value is a decimal string (precision the
    // number input would lose).
    const isScalar = field.type === "string" || field.type === "integer" || field.type === "bigint";
    const fillHere = mode === "runtime"
        ? isScalar
        : (field.type === "string" || field.type === "integer")
            && field.required
            && (field.default === undefined || siblingFormatSource);
    if (isScalar && fillHere) {
        const numeric = field.type === "integer";
        const current = value === undefined || value === null ? "" : String(value);
        const issue = scalarConstraintIssue(field, current);
        // The spec's own guidance, visible at the authoring moment (design
        // mode); constraint violations surface as the party types, in BOTH
        // modes. Display-only — the off-chain validation sign gate stays the enforcement.
        const guidance = (
            <>
                {issue && (
                    <p className="mt-1 text-xs text-error-fg" role="alert" data-testid={`${testId}-constraint`}>
                        {issue}
                    </p>
                )}
                {mode === "design" && field.description && (
                    <p className="mt-1 text-xs text-ink-muted">{field.description}</p>
                )}
            </>
        );
        // A string field's declared `format` may map to a richer input this
        // frontend registered (e.g. "geohash" → device-location picker) — the
        // open format axis. No mapping ⇒ the plain input below; the affordance
        // is progressive enhancement, never a requirement.
        if (field.type === "string") {
            // Value-driven format (resolvedFormat) wins over the static one —
            // e.g. geolocation's origin/destination follow the committed
            // geocodeStandard. Absent ⇒ the field's own declared format.
            const FormatInput = getFieldFormatInput(resolvedFormat ?? field.format);
            if (FormatInput) {
                return (
                    <div data-testid={`${testId}-field`}>
                        {label && <div className="mb-1">{label}</div>}
                        <FormatInput
                            value={current}
                            onChange={(next) => onChange(next)}
                            testId={testId}
                            pattern={field.pattern}
                            disposition={field.disposition}
                            enclosingPrivate={enclosingPrivate}
                            onCompanion={onCompanion}
                            companionWithheld={companionWithheld}
                            presets={presets}
                        />
                        {guidance}
                    </div>
                );
            }
        }
        return (
            <div data-testid={`${testId}-field`}>
                {label && <div className="mb-1">{label}</div>}
                <Input
                    type={numeric ? "number" : "text"}
                    value={current}
                    // The spec's declared default, shown as the placeholder: an
                    // untouched required field reads as what will commit
                    // (`withSpecDefaults` applies it), never as an empty demand.
                    placeholder={field.default !== undefined ? String(field.default) : undefined}
                    onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === "") onChange(undefined);
                        else onChange(numeric ? Number(raw) : raw);
                    }}
                    data-testid={testId}
                    className="rounded px-2 py-1 text-xs"
                />
                {guidance}
            </div>
        );
    }

    // Everything else has no control HERE — the value comes from its PRODUCING
    // surface (catalog fold, derivation, spec default, companion routing) or
    // stays absent. Absence of an OPTIONAL field is a valid committed state,
    // not a gap: there is no checkout clause-content surface — the old
    // "provided at checkout" promise was legacy from the ripped-out beta-tester
    // consent ceremony.
    //
    // The line says which case this is, from the spec: `optional` appears ONLY
    // on a field the spec marks optional. A REQUIRED field that defers names
    // the default the build will apply — reading "optional" over a field the
    // sign gate then refuses as missing is the contradiction that stops buyers.
    const defaultText = Array.isArray(field.default) ? field.default.join(", ") : String(field.default);
    return (
        <div className="text-xs text-ink-muted italic" data-testid={`${testId}-deferred`}>
            {labelText} — {field.required
                ? (field.default !== undefined
                    ? `required; commits as ${defaultText} unless its producing surface fills it`
                    : "required; filled by its producing surface")
                : "optional; filled by its producing surface or left unset"}
        </div>
    );
}
