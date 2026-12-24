/**
 * Fixture SpecSource for SDK tests — built from the canonical off-chain specs
 * (`clauses/*.json`) via `parseClauseSpec` + `parseProjectionHints`, the same
 * construction any consumer performs on registry-fetched spec JSON, each view
 * carrying its clause key (`computeClauseKey` = keccak256 of the canonical
 * bytes of the spec without its top-level `block`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Hex } from "viem";
import { parseClauseSpec, type ClauseSpec } from "../src/clauses/index.js";
import { computeClauseKey } from "../src/discovery.js";
import { parseProjectionHints, type ProjectionSpecView, type SpecSource } from "../src/projection.js";

const CLAUSES_DIR = path.resolve(__dirname, "../../clauses");

/** The raw spec document `clauses/<name>.json`. */
export function rawSpecOf(name: string): Record<string, unknown> {
    return JSON.parse(readFileSync(path.join(CLAUSES_DIR, `${name}.json`), "utf8"));
}

/** The clause key of `clauses/<name>.json` — keccak256 of its canonical bytes. */
const KEYS = new Map<string, Hex>();
export function keyOf(name: string): Hex {
    let key = KEYS.get(name);
    if (key === undefined) {
        key = computeClauseKey(rawSpecOf(name));
        KEYS.set(name, key);
    }
    return key;
}

/** `raw` as the parser reads it. Throws, with the parser's refusals, when it
 *  refuses the document: a test of what a spec accepts starts from a spec. */
export function parsedSpec(raw: unknown): ClauseSpec {
    const parsed = parseClauseSpec(raw);
    if (!parsed.ok) throw new Error(`spec ${String((raw as { clauseId?: unknown } | null)?.clauseId)} failed to parse: ${JSON.stringify(parsed.errors)}`);
    return parsed.spec;
}

/** The blinding field a private set declares (`parseClauseSpec`), under `name`:
 *  the mark makes it the blinding field, whatever it is called. */
export const blindingField = <N extends string>(name: N) =>
    ({ name, type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true }) as const;
export const BLINDING_FIELD = blindingField("blinding");

/** A synthetic spec document over `fields`, and over `stages` when given. Its
 *  identity says nothing: a test of the engine reads the fields alone. */
export const rawSpecWith = (fields: unknown, stages?: unknown) => ({
    clauseId: "t", version: 1, title: "T", description: "D", fields,
    ...(stages !== undefined && { stages }),
});

/** `rawSpecWith(fields, stages)`, parsed. */
export const parsedSpecWith = (fields: unknown, stages?: unknown): ClauseSpec => parsedSpec(rawSpecWith(fields, stages));

/** A projection view of a raw spec document, keyed by its own hash. */
export function viewOf(raw: Record<string, unknown>): ProjectionSpecView {
    return { ...parsedSpec(raw), clauseKey: computeClauseKey(raw), hints: parseProjectionHints(raw) };
}

/** A SpecSource over the named `clauses/*.json` specs, read by key. */
export function specSourceFromFixtures(names: readonly string[]): SpecSource {
    return specSourceOf(names.map((name) => viewOf(rawSpecOf(name))));
}

/** A SpecSource over the given views, read by key (case-insensitive). */
export function specSourceOf(views: readonly ProjectionSpecView[]): SpecSource {
    const byKey = new Map(views.map((v) => [v.clauseKey.toLowerCase(), v]));
    return {
        get: (clauseKey) => byKey.get(clauseKey.toLowerCase()),
        list: () => views,
    };
}

/** `base` plus further registrations — each its own key. */
export function specSourceWithRegistrations(
    base: SpecSource,
    extra: readonly ProjectionSpecView[],
): SpecSource {
    return specSourceOf([...base.list(), ...extra]);
}
