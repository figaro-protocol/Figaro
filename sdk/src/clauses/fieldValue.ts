/**
 * One value against one field of a clause spec: the rules `validateContent`
 * (`validate.ts`) applies to content and `parseClauseSpec` (`spec.ts`) to a
 * field's `default`, which fills the content the parties sign. Both read them
 * here, so a default that parses is a value the sign gate takes.
 *
 * It imports the field types of `spec.ts` and none of its code: the parser
 * imports this file.
 */

import { maxUint256 } from "viem";
import type {
    FieldSpec,
    StringFieldSpec,
    IntegerFieldSpec,
    BigintFieldSpec,
    EnumFieldSpec,
    ArrayFieldSpec,
    ObjectFieldSpec,
    FieldDisposition,
} from "./spec.js";
import {
    MAX_CONTENT_PATTERN_WORK,
    isPrintableAscii,
    isRunnablePattern,
    patternWorkExceeded,
    portablePatternSize,
    safeRegexTest,
} from "./safeRegex.js";
import { GEOHASH_FORMAT, capOfDisposition, grainCapOf, grainOf } from "./grain.js";
import { hasLoneSurrogate, isPlainRecord, isBytes32Hex, isAddressHex, isBytesHex, isDecimalIntegerString } from "../types.js";

export interface ValidationError {
    /** JSON-pointer-style path to the problem. */
    path: string;
    message: string;
}

/**
 * The value a content object holds under `key` as its own property, or
 * `undefined` when it holds none. A property the object inherits (`toString`,
 * `constructor`) is no value of the content: a field of that name that the
 * content leaves out is absent, as a JSON reader in any language reads it.
 */
export function ownValue(values: Record<string, unknown> | undefined, key: string): unknown {
    return values !== undefined && Object.prototype.hasOwnProperty.call(values, key) ? values[key] : undefined;
}

/**
 * Resolve a string field's format: the static `format`, unless the field
 * declares `formatFromField`, in which case the format is the committed VALUE
 * of the named sibling, then that sibling's spec `default`, then `format`.
 * One resolution for every reader: `validateContent` applies the grain cap
 * through it, and a form picks a field's input through it. It reads only
 * spec-declared names and sibling values, never a clause id.
 */
export function resolveInputFormat(
    field: FieldSpec,
    siblings: readonly FieldSpec[],
    values: Record<string, unknown> | undefined,
): string | undefined {
    return resolveFormatWith(field, values, (name) => stringDefault(siblings.find((s) => s.name === name)));
}

/** The one resolution behind `resolveInputFormat`, with the sibling's default
 *  read through `defaultOf` (the first field of that name, as `find` reads
 *  it). `validateContent` passes a map built once per object
 *  (`siblingDefaults`), so a set of n fields costs n lookups, not n squared
 *  comparisons. */
export function resolveFormatWith(
    field: FieldSpec,
    values: Record<string, unknown> | undefined,
    defaultOf: (name: string) => string | undefined,
): string | undefined {
    if (field.type !== "string") return undefined;
    if (!field.formatFromField) return field.format;
    const live = ownValue(values, field.formatFromField);
    if (typeof live === "string" && live.length > 0) return live;
    return defaultOf(field.formatFromField) ?? field.format;
}

/** A field's `default` when it is a non-empty string. */
function stringDefault(field: FieldSpec | undefined): string | undefined {
    return field !== undefined && typeof field.default === "string" && field.default.length > 0 ? field.default : undefined;
}

/** Each name of a field set mapped to its first field's string default, or
 *  `undefined` when no field of the set declares `formatFromField`. */
export function siblingDefaults(fields: readonly FieldSpec[]): Map<string, string | undefined> | undefined {
    if (!fields.some((f) => f.type === "string" && f.formatFromField)) return undefined;
    const defaults = new Map<string, string | undefined>();
    for (const f of fields) if (!defaults.has(f.name)) defaults.set(f.name, stringDefault(f));
    return defaults;
}

const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

// The other value grammars this file applies each have one home, ../types.ts:
//   - isDecimalIntegerString, the bigint grammar: a plain decimal integer,
//     optionally negative, tighter than bare `BigInt()` (which coerces `""`,
//     `"0x10"` and padded whitespace);
//   - isBytes32Hex and isAddressHex, the two hex widths, and isBytesHex,
//     whole bytes of any length;
//   - isPlainRecord: a JSON object, never null and never an array.
// A reader's tool in any language applies the same grammars, so a value gets
// one verdict whichever tool reads it.

/**
 * The pattern work one content has spent: the sum, over every value a
 * pattern is run on, of the value's length in UTF-16 units (an empty value
 * counts one, since its pattern still runs) times the pattern's expanded
 * size. Values are visited in one order: a spec's fields
 * in the order it declares them, an array's items by index, depth first.
 * When the next value would take the total past MAX_CONTENT_PATTERN_WORK,
 * the content is refused once, at `$`, and no further pattern runs. The
 * total bounds the sign gate's own work on one content, whatever spec it is
 * handed; the published format states the same limit (`pattern`).
 */
interface PatternWork {
    total: number;
    refused: boolean;
}

const CONTENT_WORK_REFUSAL = "content too long for its patterns";

/** The refusal of a string that holds a lone UTF-16 surrogate, in a content's
 *  value here and in a spec's own text (`spec.ts`). */
export const LONE_SURROGATE_MESSAGE = "string holds a lone UTF-16 surrogate";

/** Refuse a value of another type than its field's, naming the type it has. */
function unexpected(noun: string, value: unknown, path: string, errors: ValidationError[]): void {
    errors.push({ path, message: `expected ${noun}, got ${typeof value}` });
}

function validateString(
    value: unknown,
    spec: StringFieldSpec,
    path: string,
    errors: ValidationError[],
    work: PatternWork,
): void {
    if (typeof value !== "string") return unexpected("string", value, path, errors);
    // JSON.parse keeps a lone UTF-16 surrogate (`"\ud800"`); a strict JSON
    // reader in another language (Rust's serde_json, for one) refuses it.
    // The published format refuses it too (`clause-spec.schema.json`, a
    // field's `type`), so no party signs content such a reader cannot read.
    if (hasLoneSurrogate(value)) {
        errors.push({ path, message: LONE_SURROGATE_MESSAGE });
        return;
    }
    if (spec.minLength !== undefined && value.length < spec.minLength) {
        errors.push({ path, message: `string shorter than minLength ${spec.minLength}` });
    }
    const overMaxLength = spec.maxLength !== undefined && value.length > spec.maxLength;
    if (overMaxLength) {
        errors.push({ path, message: `string longer than maxLength ${spec.maxLength}` });
    }
    // A value over `maxLength` is already refused, so its pattern is not run.
    if (spec.pattern !== undefined && !overMaxLength) {
        // `pattern` comes from a permissionless clause spec, so it is
        // untrusted. A value that would cost it more than MAX_PATTERN_WORK is
        // refused unrun, and so is the whole content once its values would
        // cost their patterns more than MAX_CONTENT_PATTERN_WORK; every other
        // value is matched in time linear in its length (safeRegex.ts).
        // A pattern that cannot be run refuses the value: a parsed spec never
        // carries one, but a spec built in code may, and no value is counted
        // as matching unchecked.
        const size = portablePatternSize(spec.pattern);
        if (size === null || !isRunnablePattern(spec.pattern)) {
            errors.push({ path, message: `pattern ${spec.pattern} cannot be run` });
        } else if (patternWorkExceeded(spec.pattern, value)) {
            errors.push({ path, message: `string too long for pattern ${spec.pattern}` });
        } else if (!isPrintableAscii(value)) {
            errors.push({ path, message: `string does not match pattern ${spec.pattern}` });
        } else if (!work.refused) {
            const cost = Math.max(value.length, 1) * size;
            if (work.total + cost > MAX_CONTENT_PATTERN_WORK) {
                work.refused = true;
                errors.push({ path: "$", message: CONTENT_WORK_REFUSAL });
            } else {
                work.total += cost;
                if (!safeRegexTest(spec.pattern, value)) {
                    errors.push({ path, message: `string does not match pattern ${spec.pattern}` });
                }
            }
        }
    }
    if (spec.format !== undefined) {
        // Only the formats THIS validator knows are enforced; an unknown
        // (permissionlessly-declared) format validates as a plain string —
        // the open format axis (see StringFormat in spec.ts).
        const matches =
            spec.format === "bytes32-hex" ? isBytes32Hex(value) :
            spec.format === "address-hex" ? isAddressHex(value) :
            spec.format === "bytes-hex" ? isBytesHex(value) :
            spec.format === "iso-datetime" ? ISO_DATETIME_RE.test(value) :
            true;
        if (!matches) {
            errors.push({ path, message: `string does not match format ${spec.format}` });
        }
    }
}

function validateInteger(value: unknown, spec: IntegerFieldSpec, path: string, errors: ValidationError[]): void {
    if (typeof value !== "number" || !Number.isInteger(value)) return unexpected("integer", value, path, errors);
    // An `integer` is a JSON number, exact only inside the safe range: past
    // it two JSON texts name one JS number, and a reader in another language
    // reads a different integer from the same text. Larger values are a
    // `bigint` field's, carried as a decimal string. The published format
    // states the same bound (`clause-spec.schema.json`, a field's `type`).
    if (!Number.isSafeInteger(value)) {
        errors.push({ path, message: `value ${value} is outside the safe integer range` });
        return;
    }
    if (spec.min !== undefined && value < spec.min) {
        errors.push({ path, message: `value ${value} is below min ${spec.min}` });
    }
    if (spec.max !== undefined && value > spec.max) {
        errors.push({ path, message: `value ${value} is above max ${spec.max}` });
    }
}

function validateBigint(value: unknown, spec: BigintFieldSpec, path: string, errors: ValidationError[]): void {
    if (typeof value !== "string") return unexpected("bigint as decimal string", value, path, errors);
    if (!isDecimalIntegerString(value)) {
        errors.push({ path, message: `value "${value}" does not parse as BigInt` });
        return;
    }
    const parsed = BigInt(value);
    // The field's ABI word is uint256: a signed value or one past the word
    // validates nowhere, because it encodes nowhere. The published format
    // states the same range (`clause-spec.schema.json`, a field's `type`).
    if (value.startsWith("-") || parsed > maxUint256) {
        errors.push({ path, message: `value ${value} is outside the uint256 range` });
        return;
    }
    if (spec.min !== undefined && parsed < BigInt(spec.min)) {
        errors.push({ path, message: `value ${parsed} is below min ${spec.min}` });
    }
    if (spec.max !== undefined && parsed > BigInt(spec.max)) {
        errors.push({ path, message: `value ${parsed} is above max ${spec.max}` });
    }
}

function validateEnum(value: unknown, spec: EnumFieldSpec, path: string, errors: ValidationError[]): void {
    if (typeof value !== "string") return unexpected("enum string", value, path, errors);
    if (!spec.values.includes(value)) {
        errors.push({ path, message: `value "${value}" not in enum [${spec.values.join(", ")}]` });
        return;
    }
    // The sentinel holds a position and names no term (`EnumFieldSpec.sentinel`).
    if (value === spec.sentinel) {
        errors.push({ path, message: `value "${value}" is the enum's sentinel, which is never a valid input` });
    }
}

function validateArray(
    value: unknown,
    spec: ArrayFieldSpec,
    path: string,
    errors: ValidationError[],
    work: PatternWork,
): void {
    if (!Array.isArray(value)) return unexpected("array", value, path, errors);
    if (spec.minItems !== undefined && value.length < spec.minItems) {
        errors.push({ path, message: `array shorter than minItems ${spec.minItems}` });
    }
    if (spec.maxItems !== undefined && value.length > spec.maxItems) {
        errors.push({ path, message: `array longer than maxItems ${spec.maxItems}` });
    }
    // An item has no siblings: its format resolves to its static `format`, and
    // the array field's own disposition governs how the whole list publishes.
    const itemFormat = resolveInputFormat(spec.items, [], undefined);
    for (let i = 0; i < value.length; i++) {
        const itemPath = `${path}[${i}]`;
        validateField(value[i], spec.items, itemPath, errors, work);
        validateGrain(value[i], itemFormat, spec.disposition, itemPath, errors);
    }
}

function validateObject(
    value: unknown,
    spec: ObjectFieldSpec,
    path: string,
    errors: ValidationError[],
    work: PatternWork,
): void {
    if (!isPlainRecord(value)) return unexpected("object", value, path, errors);
    const known = new Set<string>();
    const defaults = siblingDefaults(spec.fields);
    for (const field of spec.fields) {
        known.add(field.name);
        const childPath = `${path}.${field.name}`;
        const childValue = ownValue(value, field.name);
        if (childValue === undefined) {
            if (field.required) {
                errors.push({ path: childPath, message: `required field "${field.name}" is missing` });
            }
            continue;
        }
        validateField(childValue, field, childPath, errors, work);
        const resolved = resolveFormatWith(field, value, (name) => defaults?.get(name));
        validateGrain(childValue, resolved, field.disposition, childPath, errors);
    }
    // Reject unknown fields — clause is a closed contract.
    for (const key of Object.keys(value)) {
        if (!known.has(key)) {
            const childPath = `${path}.${key}`;
            errors.push({ path: childPath, message: `unknown field "${key}" not declared in clause` });
        }
    }
}

/**
 * The grain cap, cap(disposition, geocodeStandard), for each standard
 * `grain.ts` knows: geohash, H3, S2 and Open Location Code. The caller passes
 * the field's resolved format (`resolveInputFormat`: the static `format`, or
 * the value of the sibling `formatFromField` names, then that sibling's
 * default, then `format`) and the disposition that governs the value. A string
 * whose grade is finer than that disposition's cap is refused, as is one that
 * is no code of that standard, a geohash outside its alphabet among them. It
 * keys on the spec's own attributes, never on a clause id or a field name. A
 * standard this reader carries no grain knowledge of is bounded by
 * `maxLength` only.
 */
function validateGrain(
    value: unknown,
    resolvedFormat: string | undefined,
    disposition: FieldDisposition | undefined,
    path: string,
    errors: ValidationError[],
): void {
    const cap = grainCapOf(resolvedFormat);
    if (cap === undefined || resolvedFormat === undefined || typeof value !== "string") return;
    const allowed = capOfDisposition(cap, disposition);
    const grade = grainOf(resolvedFormat, value);
    if (grade === null || grade === undefined) {
        errors.push({ path, message: `not a ${resolvedFormat} code, so its grain cannot be read` });
    } else if (grade > allowed) {
        errors.push({
            path,
            message: resolvedFormat === GEOHASH_FORMAT
                ? `a ${disposition ?? "public"} geohash carries at most ${allowed} characters; give the cell's first ${allowed} characters`
                : `a ${disposition ?? "public"} ${resolvedFormat} code carries at most ${cap.grade} ${allowed}; this one carries ${grade}`,
        });
    }
}

function validateField(
    value: unknown,
    spec: FieldSpec,
    path: string,
    errors: ValidationError[],
    work: PatternWork,
): void {
    switch (spec.type) {
        case "string": validateString(value, spec, path, errors, work); return;
        case "integer": validateInteger(value, spec, path, errors); return;
        case "bigint": validateBigint(value, spec, path, errors); return;
        case "boolean":
            if (typeof value !== "boolean") unexpected("boolean", value, path, errors);
            return;
        case "enum": validateEnum(value, spec, path, errors); return;
        case "array": validateArray(value, spec, path, errors, work); return;
        case "object": validateObject(value, spec, path, errors, work); return;
    }
}

/** The errors of one content over `fields`, the pattern work counted over it alone. */
export function contentErrors(content: unknown, fields: readonly FieldSpec[]): ValidationError[] {
    const errors: ValidationError[] = [];
    // Treat the root content as a pseudo-object with the spec's top-level fields.
    validateObject(content, { name: "$", required: true, type: "object", fields }, "$", errors, { total: 0, refused: false });
    return errors;
}

/** Whether `value` stands as the content of `field`, alone in its content: no
 *  sibling has a value, so a format a sibling names is that sibling's default
 *  (`defaultOf`), then the field's own. */
export function standsAlone(field: FieldSpec, value: unknown, defaultOf: (name: string) => string | undefined): boolean {
    const errors: ValidationError[] = [];
    validateField(value, field, "$", errors, { total: 0, refused: false });
    validateGrain(value, resolveFormatWith(field, undefined, defaultOf), field.disposition, "$", errors);
    return errors.length === 0;
}
