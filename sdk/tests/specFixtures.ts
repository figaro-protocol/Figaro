/**
 * Fixture SpecSource for SDK tests — built from the canonical off-chain specs
 * (`clauses/*.json`) via `parseClauseSpec` + `parseProjectionHints`, the same
 * construction any consumer performs on registry-fetched spec JSON, each view
 * carrying its clause key (`computeClauseKey` = keccak256 of the canonical
 * bytes of the spec without its top-level `block`).
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Hex } from "viem";
import { parseClauseSpec, type ClauseSpec } from "../src/clauses/index.js";
import type { validateContent } from "../src/clauses/validate.js";
import { computeClauseKey } from "../src/discovery.js";
import { composeAuthoredAgreements, composeAuthoredProcessDesign, parseProjectionHints, type ProjectionSpecView, type SpecSource } from "../src/projection.js";
import type { RegisteredAgreement } from "../src/process.js";

const ROOT = path.resolve(__dirname, "../..");
const CLAUSES_DIR = path.join(ROOT, "clauses");

/** The folders of authored documents at the repository's root. */
type AuthoredDir = "clauses" | "agreements" | "process-designs";

/** The `.json` files of `<dir>/`, sorted. */
export const jsonFilesIn = (dir: AuthoredDir): string[] => readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith(".json")).sort();

/** The document `<dir>/<file>`, parsed. */
export const readAuthored = (dir: AuthoredDir, file: string): ReturnType<typeof JSON.parse> =>
    JSON.parse(readFileSync(path.join(ROOT, dir, file), "utf8"));

/** The names of the specs in `clauses/`, each its file's name without `.json`. */
export const clauseNames = (): string[] => jsonFilesIn("clauses").map((f) => f.replace(/\.json$/, ""));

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
/** A private field that is not the blinding field: what a private set holds beside it. */
export const SECRET_FIELD = { name: "secret", type: "string", required: true, disposition: "private" } as const;

/** A public field: what a public set holds. */
export const OPEN_FIELD = { name: "open", type: "string", required: true } as const;

/** Keys a stage may have, the decimal of an integer 0..255 in its one spelling,
 *  and spellings the parser refuses. */
export const STAGE_KEYS = ["0", "1", "2", "3", "255"] as const;
export const NOT_STAGE_KEYS = ["01", "00", "+1", " 1", "1 ", "1.0", "0x1", "-0", "", "256", "1e1", "\u0661", "a"] as const;

/** A credential as its holder declares it: the register of the institution
 *  that issued it, its name and its identifier there. */
export const DECLARED_CREDENTIAL = {
    credentialRegisterUri: "https://data.cityofnewyork.us/resource/xjfq-wh2d.json?license_number={id}",
    credentialTitle: "NYC TLC For-Hire Vehicle Driver License",
    credentialId: "500458",
};

/** A synthetic spec document over `fields`, and over `stages` when given. Its
 *  identity says nothing: a test of the engine reads the fields alone. */
export const rawSpecWith = (fields: unknown, stages?: unknown) => ({
    clauseId: "t", version: 1, title: "T", description: "D", fields,
    ...(stages !== undefined && { stages }),
});

/** `rawSpecWith(fields, stages)`, parsed. */
export const parsedSpecWith = (fields: unknown, stages?: unknown): ClauseSpec => parsedSpec(rawSpecWith(fields, stages));

/** A designer's values for two clauses whose specs carry a design fill: the
 *  documents of `figaro-consent`, and the anticipated events of
 *  `figaro-property-transfer`. */
export const DESIGNER_DOCUMENTS = [{ documentHash: `0x${"d0".repeat(32)}`, documentVersion: "1.0.0", documentTitle: "Terms of Service" }];
export const DESIGNER_EVENTS = ["Sale of the consignment agreed mid-voyage, ownership passing at resolution"];

/** A projection view of a raw spec document, keyed by its own hash. */
export function viewOf(raw: Record<string, unknown>): ProjectionSpecView {
    return { ...parsedSpec(raw), clauseKey: computeClauseKey(raw), hints: parseProjectionHints(raw) };
}

/** A SpecSource over the named `clauses/*.json` specs, read by key. */
export function specSourceFromFixtures(names: readonly string[]): SpecSource {
    return specSourceOf(names.map((name) => viewOf(rawSpecOf(name))));
}

/** A SpecSource over every spec in `clauses/`. */
export function specSourceOfEveryClause(): SpecSource {
    return specSourceFromFixtures(clauseNames());
}

/** Every authored agreement in `agreements/`, as written, by its file's name
 *  without `.json`: what `composeAuthoredAgreements` takes. */
export function authoredAgreements(): Record<string, object> {
    return Object.fromEntries(jsonFilesIn("agreements").map((f) => [f.replace(/\.json$/, ""), readAuthored("agreements", f)]));
}

/** The reference process design `process-designs/<file>`, composed over
 *  `agreements/` and `clauses/` as the seeding derives it. */
export function referenceDesign(file: string) {
    const specs = specSourceOfEveryClause();
    const byName: Record<string, RegisteredAgreement> = {};
    for (const [name, { document }] of Object.entries(composeAuthoredAgreements(authoredAgreements(), specs))) byName[name] = document;
    return composeAuthoredProcessDesign(readAuthored("process-designs", file), byName, specs);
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

/** Each refusal of a content as its path and its words, and none for a content the clause takes. */
export const messagesOf = (result: ReturnType<typeof validateContent>): string[] =>
    result.ok ? [] : result.errors.map((e) => `${e.path} ${e.message}`);
