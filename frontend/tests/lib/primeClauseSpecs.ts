/**
 * Prime the clauseSpecSource cache from the canonical off-chain specs
 * (`clauses/*.json`) — the same specs the seeding pins as canonical bytes and
 * registers under their clause key (`computeClauseKey`, the hash of the spec
 * without its `block`). Vitest has no chain, so the
 * fetcher stub reads the file the URI names and hands back its canonical
 * bytes; everything downstream of the cache behaves exactly as it does after
 * `useClauseSpecs` warms it from the registry.
 *
 * `keyOf(name)` is the ONE way a test locates a clause by the name a human
 * reads: it looks the name up among the specs loaded into the cache and
 * returns that spec's key — never a hardcoded key.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
    canonicalize,
    computeClauseKey,
    resolveAuthoredClauseKeys,
    agreementHashOf,
    composeAuthoredProcessDesign,
    composeAuthoredAgreement,
    composeAuthoredAgreements,
    type ProcessDesign,
    type RegisteredAgreement,
    type Hex,
    type HydratedProcessDesign,
} from "@figaro-protocol/sdk";
import { hydrateInlineWith, type InlineDesign } from "../../../test/fixtures/hydrateInline";
import { listKnownClauses, loadClauseSpec, setClauseSpecFetcher, specSource } from "@/lib/shared/clauseSpecSource";

// Vitest runs with cwd = frontend/ (the vitest config root).
const EXAMPLES_DIR = path.resolve(process.cwd(), "../clauses");

/** The bytes a designer pins for `spec` — its canonical JSON, `block`
 *  included — and its clause key (the spec without `block`, hashed). Tests that serve a spec of their own pin it through this. */
/** The geocoder a designer sets in `figaro-geolocation`: a URL nothing answers at. */
export const GEOCODER = "https://geocoder.invalid/search";

/** The one document `figaro-consent` names in the design of case `caseId`. */
export const consentDocuments = (caseId: number) => [{ documentHash: `0x${"d0".repeat(32)}`, documentVersion: "1.0.0", documentTitle: `Terms ${caseId}` }];

export function pinSpec(spec: unknown): { clauseKey: Hex; bytes: string } {
    return { clauseKey: computeClauseKey(spec), bytes: canonicalize(spec) };
}

/** The authored JSON of `clauses/<name>.json` as parsed: the spec a test pins
 *  a variant of. */
export function authoredSpec(name: string) {
    return JSON.parse(readFileSync(path.join(EXAMPLES_DIR, `${name}.json`), "utf8"));
}

/** A spec with the members `over` names, and those `design` names in its design block: the variant a test pins beside the authored one. */
export function specVariant<S extends { block: { design: object } }, O extends object>(spec: S, over: O, design: Record<string, unknown>) {
    return { ...spec, ...over, block: { ...spec.block, design: { ...spec.block.design, ...design } } };
}

/** A fetcher that serves the canonical bytes of the JSON file a URI names —
 *  what a gateway returns for a spec the seeding pinned. */
export async function canonicalFileBytes(uri: string): Promise<string> {
    return canonicalize(JSON.parse(readFileSync(uri, "utf8")));
}

/** Load the named off-chain specs into the cache — or every example spec when
 *  called with no argument — as `useClauseSpecs` loads them from the registry.
 *  Idempotent (loadClauseSpec caches). Names here are FILE names in
 *  `clauses/`, the maintainer's authored source. */
export async function primeClauseSpecs(clauseFiles?: readonly string[]): Promise<void> {
    const files = clauseFiles
        ?? readdirSync(EXAMPLES_DIR)
            .filter((f) => f.endsWith(".json"))
            .map((f) => f.replace(/\.json$/u, ""));
    setClauseSpecFetcher(canonicalFileBytes);
    for (const name of files) {
        const file = path.join(EXAMPLES_DIR, `${name}.json`);
        await loadClauseSpec(computeClauseKey(JSON.parse(readFileSync(file, "utf8"))), file);
    }
}

/** The key of the ONE loaded spec whose own `clauseId` is `name` (and whose
 *  `version` is `version`, when given). Throws when none or several match —
 *  a test that loaded two specs of one name says which. */
export function keyOf(name: string, version?: number): Hex {
    const matches = listKnownClauses().filter((c) => c.clauseId === name && (version === undefined || c.version === version));
    if (matches.length !== 1) {
        throw new Error(`keyOf("${name}"${version === undefined ? "" : `, ${version}`}): ${matches.length} loaded specs match`);
    }
    return matches[0].clauseKey;
}

/** The specs in `clauses/` as the seeding's authored spec set — each with the
 *  its clause key — for tests that load the maintainer's
 *  name-authored `agreements/*.json` / `process-designs/*.json` / `members/*.json`. */
export function authoredSpecSet(): { list(): { clauseKey: Hex; clauseId: string; version: number; spec: Record<string, unknown> }[] } {
    const specs = readdirSync(EXAMPLES_DIR)
        .filter((f) => f.endsWith(".json"))
        .sort()
        .map((f) => {
            const spec = JSON.parse(readFileSync(path.join(EXAMPLES_DIR, f), "utf8")) as Record<string, unknown> & { clauseId: string; version: number };
            return { clauseKey: computeClauseKey(spec), clauseId: spec.clauseId, version: spec.version, spec };
        });
    return { list: () => specs };
}

/** An authored document (process design, profile, catalog) with its clause names
 *  resolved to keys over `clauses/` — what the seeding pins. */
export function resolveAuthored<T extends object>(doc: T): T {
    return resolveAuthoredClauseKeys(doc, authoredSpecSet());
}

/** The reference process designs' authored agreements (`agreements/*.json`),
 *  composed over the primed specs by name, each pick resolved within the set
 *  (`composeAuthoredAgreements`) — what the seeding registers. */
export function authoredAgreements(): Record<string, RegisteredAgreement> {
    const dir = path.resolve(process.cwd(), "../agreements");
    const authored: Record<string, object> = {};
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
        authored[file.replace(/\.json$/, "")] = JSON.parse(readFileSync(path.join(dir, file), "utf8"));
    }
    return Object.fromEntries(Object.entries(composeAuthoredAgreements(authored, specSource())).map(([name, { document }]) => [name, document]));
}

/** A reference process design (`process-designs/<name>`) built exactly as the seeding
 *  builds it: over the authored agreements its agreements name
 *  (`composeAuthoredProcessDesign`), every registered agreement beside the process design,
 *  keyed by lowercased key, as a registry read hands them to checkout. */
export function referenceProcessDesign(name: string): HydratedProcessDesign {
    const authored = JSON.parse(readFileSync(path.resolve(process.cwd(), "../process-designs", name), "utf8")) as object;
    const { processDesign, agreements } = composeAuthoredProcessDesign(authored, authoredAgreements(), specSource());
    const byKey: Record<Hex, RegisteredAgreement> = {};
    for (const [key, doc] of Object.entries(agreements)) byKey[key.toLowerCase() as Hex] = doc;
    return { processDesign, agreements: byKey };
}

/** The inline clause sets keyed as written: the one copy the SDK's tests share, which refuses an agreement of no clause. */
const hydrateInline = hydrateInlineWith(agreementHashOf);

/** A hydrated process design from the INLINE shape a test writes
 *  (`agreements[].clauses` by clause key or name, `agreements[].follows` the
 *  `agreement-<j>` labels of the entries it follows): each entry's
 *  `follows` carried onto it and each agreement's agreement keyed — every
 *  registered agreement beside the process design, keyed by lowercased key, as a
 *  registry read hands them to checkout. By default each inline agreement
 *  composes as the seeding composes an authored one
 *  (`composeAuthoredAgreement` over the primed specs, value-free but for
 *  design fills; prime the specs first) and the process design builds over them
 *  (`composeAuthoredProcessDesign`); `{ compose: false }` keys each inline clause set as
 *  written, values included, and refuses an agreement of no clause (`test/fixtures/hydrateInline.ts`). */
export function hydrateAuthored(authored: object, opts: { compose?: boolean } = {}): HydratedProcessDesign {
    const byKey: Record<Hex, RegisteredAgreement> = {};
    if (opts.compose !== false) {
        const { agreements: written, ...rest } = authored as {
            agreements: { id?: string; clauses: Record<string, Record<string, unknown>>; follows?: string[] }[];
        } & Record<string, unknown>;
        const byName: Record<string, RegisteredAgreement> = {};
        const entries = written.map((entry, i) => {
            const id = entry.id ?? `agreement-${i}`;
            byName[id] = composeAuthoredAgreement({ clauses: entry.clauses }, specSource()).document;
            return { id, agreement: id, ...(entry.follows ? { follows: [...entry.follows] } : {}) };
        });
        const { processDesign, agreements } = composeAuthoredProcessDesign({ ...rest, agreements: entries }, byName, specSource());
        for (const [key, doc] of Object.entries(agreements)) byKey[key.toLowerCase() as Hex] = doc;
        return { processDesign, agreements: byKey };
    }
    return hydrateInline(authored as InlineDesign & Omit<ProcessDesign, "agreements">);
}
