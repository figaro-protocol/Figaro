/**
 * Content validator — validates a content value against a parsed ClauseSpec.
 *
 * Call sites: frontend form gates, SDK agent-action preflight. This is the
 * sign gate of this project's tools. It applies the rules of the published
 * clause format (`clause-spec.schema.json`): the spec format's (the
 * disposition, `formatFromField`, the private set's blinding field and its
 * one shape, the enum's 256 values) and content validation's (the grain cap
 * of geohash, H3, S2 and Open Location Code by disposition, `validateGrain`
 * in `fieldValue.ts`, where the rules of one value stand, among them). Its verdicts are pinned case by case in
 * `tests/clauses/engineVectors.test.ts`, and `tests/clauses/clauseFuzz.test.ts`
 * runs it on generated specs and content.
 *
 * Neither path validates content shape on-chain or in the proof program: the
 * coordinator, and the proof program on the batch path, merkle-bind an
 * attestation to its signed agreement and carry the evidence's fingerprint.
 * Well-formedness is this layer's job and a reader's check against the spec
 * the clause key names. There are no per-clause validator contracts,
 * permanently.
 */

import type { ClauseSpec } from "./spec.js";
import { contentErrors, type ValidationError } from "./fieldValue.js";
import { contentFieldsFor } from "./encode.js";
import { isPlainRecord } from "../types.js";

export type ValidationResult =
    | { ok: true }
    | { ok: false; errors: ValidationError[] };

/** The errors as one line, each named by its path: the wording every refusal
 *  that lists validation or parse errors ends in. */
export function formatValidationErrors(errors: readonly ValidationError[]): string {
    return errors.map((e) => `${e.path}: ${e.message}`).join("; ");
}

export interface ValidateOptions {
    /** If set and the spec has a matching `stages[stage]`, use those fields. */
    stage?: number;
}

/**
 * Validate content against a ClauseSpec. If `options.stage` is set and the
 * spec defines a matching stage override, those fields are used; otherwise
 * the spec's default `fields` apply. One call is one content: the pattern
 * work it may spend, MAX_CONTENT_PATTERN_WORK, is counted over this call
 * alone — one clause entry's signed content, or one attestation's stage
 * content.
 */
export function validateContent(
    content: unknown,
    spec: ClauseSpec,
    options: ValidateOptions = {},
): ValidationResult {
    const errors = contentErrors(content, contentFieldsFor(spec, options));
    return errors.length > 0 ? { ok: false, errors } : { ok: true };
}

/**
 * Validate the content the parties SIGN for a clause: the content committed
 * under the `checkoutHash`. A spec that declares `emptyAnchor` signs the
 * empty anchor `{}` and nothing else; every other spec's signed content,
 * `{}` included, validates over its top-level `fields` (`validateContent`
 * with no stage). The rule reads the spec's top level, never its `block`.
 */
export function validateSignedContent(content: unknown, spec: ClauseSpec): ValidationResult {
    if (spec.emptyAnchor !== true) return validateContent(content, spec);
    const empty = isPlainRecord(content)
        && Object.keys(content).length === 0;
    return empty ? { ok: true } : {
        ok: false,
        errors: [{ path: "$", message: "the spec declares emptyAnchor: its signed content is the empty anchor {}" }],
    };
}
