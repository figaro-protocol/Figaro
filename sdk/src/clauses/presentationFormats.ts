/**
 * Two value formats for a credential a party shows to its counterparty, and
 * the one way a reader finds the fields that carry them in a clause spec.
 *
 *   - `presentation-request-v1`: what must be shown (the holder's
 *     role, the standard, the query, the issuers accepted). Published as
 *     `presentation-request.schema.json`.
 *   - `presentation-v1`: the holder's presentation, made for one
 *     order. Published as `presentation.schema.json`.
 *
 * Each value is the canonical JSON (`canonicalize`) of its object, held in a
 * string field of the clause. The clause format's `format` axis is open, so
 * `validateContent` and the encoder treat both as plain strings; this module
 * is the tool that reads them. A reader finds the fields by their declared
 * format (`presentationFieldsOf`), never by a field's name or a clause's
 * name, so a stranger's clause that declares the two formats is read the
 * same way. Nothing here checks a presentation: that is a verifier's work
 * (`checkPresentation`, `sdk/src/presentation.ts`). No contract reads either
 * value.
 */

import { canonicalize } from "../agreement.js";
import { strippingReviver } from "../safeJson.js";
import { isBytes32Hex, isPlainRecord } from "../types.js";
import { stageOfKey, type ClauseSpec, type FieldSpec } from "./spec.js";
import { formatValidationErrors } from "./validate.js";
import type { ValidationError } from "./fieldValue.js";

/** The `format` of a string field whose value is a presentation request. */
export const PRESENTATION_REQUEST_FORMAT = "presentation-request-v1";

/** The `format` of a string field whose value is a presentation. */
export const PRESENTATION_FORMAT = "presentation-v1";

/** A presentation request (`presentation-request-v1`): what a party
 *  of an order must show of a credential it holds. */
export interface PresentationRequestV1 {
    /** Which party of the order presents: its seller or its buyer. */
    holder: "seller" | "buyer";
    /** An open identifier of the presentation standard and its version. A
     *  reader routes the check to the verifier it registered under it. */
    standard: string;
    /** What must be shown, in the standard's own terms. Never null. */
    query: unknown;
    /** The issuer identifiers accepted, in the standard's own terms; empty
     *  accepts any issuer, and the counterparty judges the one shown. */
    issuers: string[];
    /** keccak256 of a circuit's verification key, for a circuit standard. */
    circuitKey?: `0x${string}`;
    /** The oldest status accepted, in seconds before the time of the check. */
    maxStatusAge?: number;
}

/** A presentation (`presentation-v1`): the holder's presentation of a
 *  credential, made for one order. */
export interface PresentationV1 {
    /** The standard, the same identifier as the request's. */
    standard: string;
    /** The standard's own serialization of the presentation. Never null. */
    presentation: unknown;
    /** The issuer's verification material as the holder resolved it. */
    issuerMaterial?: unknown;
    /** The status evidence shown, where the standard does not prove status. */
    status?: unknown;
}

/** What a parse of one value returns: the value, or every place it breaks
 *  its format, each by a path under `$`. */
export type PresentationFormatParse<T> =
    | { ok: true; value: T }
    | { ok: false; errors: ValidationError[] };

const REQUEST_KEYS: ReadonlySet<string> = new Set(["holder", "standard", "query", "issuers", "circuitKey", "maxStatusAge"]);
const PRESENTATION_KEYS: ReadonlySet<string> = new Set(["standard", "presentation", "issuerMaterial", "status"]);

/** The object a value's text holds, read with prototype keys stripped and
 *  refused unless the text is the object's canonical JSON. */
function readCanonicalObject(text: unknown, errors: ValidationError[]): Record<string, unknown> | null {
    if (typeof text !== "string") {
        errors.push({ path: "$", message: "the value is a string holding canonical JSON" });
        return null;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text, strippingReviver);
    } catch {
        errors.push({ path: "$", message: "the value is not JSON" });
        return null;
    }
    if (!isPlainRecord(parsed)) {
        errors.push({ path: "$", message: "the value is a JSON object" });
        return null;
    }
    if (canonicalize(parsed) !== text) {
        errors.push({ path: "$", message: "the value is not in canonical form (sorted keys at every depth, no whitespace)" });
        return null;
    }
    return parsed;
}

function unknownKeys(value: Record<string, unknown>, known: ReadonlySet<string>, errors: ValidationError[]): void {
    for (const key of Object.keys(value)) {
        if (!known.has(key)) errors.push({ path: `$.${key}`, message: "the format declares no such key" });
    }
}

function requireStandard(value: Record<string, unknown>, errors: ValidationError[]): void {
    if (typeof value.standard !== "string" || value.standard.length === 0) {
        errors.push({ path: "$.standard", message: "standard is a non-empty string" });
    }
}

function requireNonNull(value: Record<string, unknown>, key: string, errors: ValidationError[]): void {
    if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === null) {
        errors.push({ path: `$.${key}`, message: `${key} is present and not null` });
    }
}

/** The request's rules over a parsed object, one error per broken rule. */
function requestErrors(value: Record<string, unknown>): ValidationError[] {
    const errors: ValidationError[] = [];
    unknownKeys(value, REQUEST_KEYS, errors);
    if (value.holder !== "seller" && value.holder !== "buyer") {
        errors.push({ path: "$.holder", message: 'holder is "seller" or "buyer"' });
    }
    requireStandard(value, errors);
    requireNonNull(value, "query", errors);
    if (!Array.isArray(value.issuers)) {
        errors.push({ path: "$.issuers", message: "issuers is an array of non-empty strings" });
    } else {
        value.issuers.forEach((issuer, i) => {
            if (typeof issuer !== "string" || issuer.length === 0) {
                errors.push({ path: `$.issuers[${i}]`, message: "an issuer is a non-empty string" });
            }
        });
    }
    if (value.circuitKey !== undefined && !(isBytes32Hex(value.circuitKey) && value.circuitKey === value.circuitKey.toLowerCase())) {
        errors.push({ path: "$.circuitKey", message: "circuitKey is 32 bytes of lower-case hex" });
    }
    if (value.maxStatusAge !== undefined
        && !(typeof value.maxStatusAge === "number" && Number.isSafeInteger(value.maxStatusAge) && value.maxStatusAge >= 0)) {
        errors.push({ path: "$.maxStatusAge", message: "maxStatusAge is a non-negative integer of seconds" });
    }
    return errors;
}

/** The presentation's rules over a parsed object, one error per broken rule. */
function presentationErrors(value: Record<string, unknown>): ValidationError[] {
    const errors: ValidationError[] = [];
    unknownKeys(value, PRESENTATION_KEYS, errors);
    requireStandard(value, errors);
    requireNonNull(value, "presentation", errors);
    return errors;
}

function parseWith<T>(text: unknown, rules: (value: Record<string, unknown>) => ValidationError[]): PresentationFormatParse<T> {
    const errors: ValidationError[] = [];
    const value = readCanonicalObject(text, errors);
    if (value === null) return { ok: false, errors };
    const broken = rules(value);
    return broken.length > 0 ? { ok: false, errors: broken } : { ok: true, value: value as T };
}

function encodeWith(value: unknown, rules: (value: Record<string, unknown>) => ValidationError[], noun: string): string {
    if (!isPlainRecord(value)) throw new Error(`${noun}: $: the value is a JSON object`);
    const text = canonicalize(value);
    const reread = parseWith<unknown>(text, rules);
    if (!reread.ok) throw new Error(`${noun}: ${formatValidationErrors(reread.errors)}`);
    return text;
}

/**
 * Read a field value of format `presentation-request-v1`. Refuses a
 * value that is not a string, not JSON, not an object, not in canonical form,
 * or that breaks a rule of `presentation-request.schema.json`, naming each
 * place by its path.
 */
export function parsePresentationRequest(text: unknown): PresentationFormatParse<PresentationRequestV1> {
    return parseWith<PresentationRequestV1>(text, requestErrors);
}

/**
 * Read a field value of format `presentation-v1`. Refuses a value that
 * is not a string, not JSON, not an object, not in canonical form, or that
 * breaks a rule of `presentation.schema.json`, naming each place by its path.
 * It reads the shape only; whether the presentation verifies is a verifier's
 * question (`checkPresentation`).
 */
export function parsePresentation(text: unknown): PresentationFormatParse<PresentationV1> {
    return parseWith<PresentationV1>(text, presentationErrors);
}

/** The field value of a request: its canonical JSON. Throws, naming each
 *  broken rule by its path, when the request breaks its format. */
export function encodePresentationRequest(request: PresentationRequestV1): string {
    return encodeWith(request, requestErrors, "encodePresentationRequest");
}

/** The field value of a presentation: its canonical JSON. Throws, naming
 *  each broken rule by its path, when the presentation breaks its format. */
export function encodePresentation(presentation: PresentationV1): string {
    return encodeWith(presentation, presentationErrors, "encodePresentation");
}

/** Where a clause spec carries a presentation request and its presentation:
 *  the committed field that holds the request, and the stage and field of
 *  the attested set that holds the presentation. */
export interface PresentationFields {
    /** The name of the top-level field of format `presentation-request-v1`. */
    request: string;
    /** The stage whose declared set holds the presentation field. */
    stage: number;
    /** The name of that stage's field of format `presentation-v1`. */
    presentation: string;
}

const isStringOfFormat = (format: string) => (field: FieldSpec): boolean =>
    field.type === "string" && field.format === format;

/**
 * The fields a spec declares for a presentation request and its
 * presentation, found by their declared `format` alone, or `undefined` when
 * the spec does not declare exactly one of each:
 *   - exactly one top-level field of `fields` of format
 *     `presentation-request-v1`;
 *   - exactly one field, across every set the spec declares in `stages`, of
 *     format `presentation-v1`, and that field is private, so a
 *     presentation is never routed into a set a public place shows.
 * A spec with two of either format plays no part: the reader cannot tell
 * which field holds what. It reads no field name and no clause name.
 */
export function presentationFieldsOf(spec: ClauseSpec): PresentationFields | undefined {
    const requests = spec.fields.filter(isStringOfFormat(PRESENTATION_REQUEST_FORMAT));
    if (requests.length !== 1) return undefined;
    const found: { stage: number; field: FieldSpec }[] = [];
    for (const [key, fields] of Object.entries(spec.stages ?? {})) {
        const stage = stageOfKey(key);
        if (stage === undefined) continue;
        for (const field of fields) if (isStringOfFormat(PRESENTATION_FORMAT)(field)) found.push({ stage, field });
    }
    if (found.length !== 1) return undefined;
    const [only] = found;
    if (only!.field.disposition !== "private") return undefined;
    return { request: requests[0]!.name, stage: only!.stage, presentation: only!.field.name };
}
