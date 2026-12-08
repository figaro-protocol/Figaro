/**
 * Clause-spec source — the in-memory cache of clause specs, fed ONLY from
 * chain → IPFS.
 *
 * The on-chain the list of keys' `Registered` event carries the clause KEY
 * — `keccak256` of the canonical bytes of the spec without its top-level
 * `block` — and a `contentURI` (IPFS) locator. `loadClauseSpec(clauseKey, uri)`
 * fetches the bytes at that locator, parses them, checks that the spec without
 * `block` hashes to the key, and caches the spec under the key; every sync read
 * below names a key and resolves against that cache.
 * The spec's own `clauseId` and `version` are its presentation fields — a
 * title and a lineage counter a reader shows — never an identity: two specs
 * with one name are two clauses. There is NO bundled spec set and NO fallback
 * — a spec the chain doesn't point at is simply unknown. The `useClauseSpecs`
 * hook warms the cache at the app boundary (it reads the registry events and
 * loads each `contentURI`), the same way assemblies load.
 *
 * Spec-derived reads (title, article, attestation tier, enum vocabulary, drawer
 * nesting) live here so there is one source and no parallel taxonomy module.
 */

import { contentFieldsFor, declaredStageFields, fieldCarriesPrivate, parseClauseSpec, stageOfKey, type ClauseSpec, type FieldSpec, type EnumFieldSpec, type SpecParseError } from "@figaro-protocol/sdk/clauses";
import { parseBlockBinding, type ClauseBlockBinding, type JurisdictionMark, type RegisterLinkMark } from "@/lib/shared/clauseBlockBinding";
import { PROVENANCE_LEAF_KEY, anchorClauseSpec, deriveAnchored, specEndpoints, specMarkedFields, type Anchored, type EndpointsMark, type Hex, type ProjectionHints, type ProjectionSpecView, type SpecSource } from "@figaro-protocol/sdk";
import { DEFAULT_IPFS_SERVICE, fetchCappedBinary } from "@/lib/shared/ipfsService";
import { checkContentAddress } from "@/lib/shared/contentAddress";
import { truncateHex } from "@/lib/shared/formatHex";

/** A loaded clause spec: the SDK `ClauseSpec` (content-only — `fields`/`stages`),
 *  its frontend-parsed `block` slice (pure presentation the frontend owns —
 *  `clauseBlockBinding`, parsed off the same fetched document at load; the
 *  clause key does not cover it), and the clause KEY it was loaded under. */
export type ClauseSpecWithBlock = ClauseSpec & { clauseKey: Hex; block?: ClauseBlockBinding };

/** Every map below is keyed by the lower-cased clause key. */
const norm = (clauseKey: string): string => clauseKey.toLowerCase();

/** Only a spec read out of bytes that hashed to its registry key enters: the
 *  cache holds `Anchored` specs, so a load path that skips the check does not
 *  compile. */
const SPEC_CACHE = new Map<string, Anchored<ClauseSpecWithBlock>>();
/** Permanent load failures, keyed like the spec cache by clause key. */
const SPEC_LOAD_ERRORS = new Map<string, string>();

/** clause key → the parent FIELD name it nests under in the drawer, read from the
 *  spec's `block.design.nestsUnder`. Populated as specs load. Drives the drawer's
 *  cross-clause nesting (e.g. a proximity policy renders nested under the
 *  handoff clause's `handoff` array field). Read from the spec; never a hardcoded tree.
 *
 *  `nestsUnder` names a field, and means "this clause REFINES that field" — a
 *  DIFFERENT job from `block.design.article`, which GROUPS co-equal clauses together. Do not
 *  reach for `nestsUnder` to say "these clauses belong together" (that's `article`); the
 *  target must be a STRUCTURED field (enum/array/object) a sub-clause elaborates, never a
 *  scalar. Enforced by scripts/lint-clause-nests-under-a-field.sh. */
const NESTS_UNDER = new Map<string, string>();

// ── Loading (chain → IPFS) ───────────────────────────────────────────────────

/**
 * Fetcher hook — URI → the pinned BYTES (or their exact text), handed over
 * unparsed; `anchorClauseSpec` parses them and checks the spec against the key.
 * The default resolves an `ipfs://` locator through the gateway, fetches it,
 * and accepts the bytes only when they hash to the CID the URI names
 * (`checkContentAddress`): the clause key leaves the `block` out, so the CID
 * is what holds the `block` read here to the bytes the registrant pinned.
 * Tests swap in a stub via `setClauseSpecFetcher`.
 */
export type ClauseSpecFetcher = (uri: string) => Promise<Uint8Array | string>;

/** The refusal of fetched bytes that are not the content their URI names, or
 *  of a URI that names its content in a form the frontend cannot recompute.
 *  The bytes are wrong, not merely not served yet, so the load keeps it as a
 *  permanent failure. */
class ContentAddressRefusal extends Error {}

/** The default fetcher: the gateway read, then the content-address check.
 *  Exported so a test can put it back after a stub. @internal */
export const defaultClauseSpecFetcher: ClauseSpecFetcher = async (uri) => {
    const url = DEFAULT_IPFS_SERVICE.resolveFetchUrl(uri);
    if (!url) throw new Error(`Cannot resolve clause spec URI: ${uri}`);
    // Size-capped fetch (F4): a permissionlessly-registered clause pointing at
    // a multi-GB pin aborts mid-stream instead of OOMing every clause surface —
    // the DoS sibling of the MAX_FIELD_DEPTH parse cap. The bytes go to
    // `anchorClauseSpec` undecoded, which refuses invalid UTF-8.
    const response = await fetchCappedBinary(url);
    if (!response.ok || response.bytes === null) throw new Error(`Failed to fetch clause spec at ${uri}: ${response.status} ${response.statusText}`);
    const check = checkContentAddress(uri, response.bytes);
    if (check !== "match") {
        throw new ContentAddressRefusal(
            check === "mismatch" ? `the bytes served for ${uri} do not hash to its CID` : `${uri} names no CID in a form the frontend can verify`,
        );
    }
    return response.bytes;
};

let activeFetcher: ClauseSpecFetcher = defaultClauseSpecFetcher;

/** Replace the default fetcher (test-only). @internal */
export function setClauseSpecFetcher(fetcher: ClauseSpecFetcher): void {
    activeFetcher = fetcher;
}

/** Register a loaded spec into the cache + the derived maps, under its key:
 *  two specs that share a name are two cache entries — two clauses. */
function cacheSpec(spec: Anchored<ClauseSpecWithBlock>): void {
    SPEC_CACHE.set(norm(spec.clauseKey), spec);
    const nestsUnder = spec.block?.design.nestsUnder;
    if (typeof nestsUnder === "string" && nestsUnder.length > 0) NESTS_UNDER.set(norm(spec.clauseKey), nestsUnder);
}

/**
 * Async load — fetch a spec's pinned bytes from its IPFS locator, verify the
 * spec they hold against `clauseKey`, parse, cache, and return the spec. Idempotent: a spec
 * already cached resolves immediately. Throws on parse / network failure /
 * integrity mismatch (no silent fallback). PERMANENT failures — the bytes are
 * wrong, not merely not served yet: bytes that are not the content their CID
 * names, integrity mismatch, unparseable spec or block — are kept under
 * `getClauseSpecLoadError`, so a re-reading consumer can leave them alone; a
 * network miss keeps nothing and is re-read.
 * The check (`anchorClauseSpec`) parses the fetched bytes, drops the top-level
 * `block`, canonicalizes and hashes: a spec whose protocol half differs from
 * the key never enters the cache. The key leaves the `block` and the byte form
 * out; the default fetcher's CID check holds both to the bytes the registrant
 * pinned.
 */
export async function loadClauseSpec(clauseKey: Hex, uri: string): Promise<Anchored<ClauseSpecWithBlock>> {
    const cached = SPEC_CACHE.get(norm(clauseKey));
    if (cached !== undefined) return cached;
    let fetched: Uint8Array | string;
    try {
        fetched = await activeFetcher(uri);
    } catch (err) {
        if (err instanceof ContentAddressRefusal) SPEC_LOAD_ERRORS.set(norm(clauseKey), `content-address failure: ${err.message}`);
        throw err;
    }
    const anchored = anchorClauseSpec(fetched, clauseKey);
    if (anchored === null) {
        const detail = `the spec at ${uri}, without its block, does not hash to the clause key ${clauseKey}`;
        SPEC_LOAD_ERRORS.set(norm(clauseKey), `integrity failure: ${detail}`);
        throw new Error(`Clause spec integrity failure: ${detail}`);
    }
    const spec = deriveAnchored(anchored, (raw) => specFromAnchoredDocument(raw, clauseKey, uri));
    cacheSpec(spec);
    return spec;
}

/** The spec and its `block` slice, read out of a document already verified
 *  against the clause key (the key covers the spec without `block`). Throws, recording a permanent load error, when the bytes
 *  are not a well-formed spec. */
function specFromAnchoredDocument(raw: unknown, clauseKey: Hex, uri: string): ClauseSpecWithBlock {
    const parsed = parseClauseSpec(raw);
    if (!parsed.ok) {
        const detail = parsed.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
        SPEC_LOAD_ERRORS.set(norm(clauseKey), `spec at ${uri} failed to parse: ${detail}`);
        throw new Error(`Clause spec at ${uri} failed to parse: ${detail}`);
    }
    // Parse the `block` presentation slice off the SAME spec JSON (the SDK parser
    // ignores it — it's content-only). A malformed block is a hard parse failure,
    // same as a malformed content field: surfaced, never silently dropped.
    const rawBlock = (raw as { block?: unknown })?.block;
    let block: ClauseBlockBinding | undefined;
    if (rawBlock !== undefined) {
        const blockErrors: SpecParseError[] = [];
        const parsedBlock = parseBlockBinding(rawBlock, "$.block", blockErrors);
        if (parsedBlock === null) {
            const detail = blockErrors.map((e) => `${e.path}: ${e.message}`).join("; ");
            SPEC_LOAD_ERRORS.set(norm(clauseKey), `spec at ${uri} block binding failed to parse: ${detail}`);
            throw new Error(`Clause spec at ${uri} block binding failed to parse: ${detail}`);
        }
        block = parsedBlock;
    }
    const key = clauseKey.toLowerCase() as Hex;
    return block !== undefined ? { ...parsed.spec, clauseKey: key, block } : { ...parsed.spec, clauseKey: key };
}

/** Test-only — clear all caches. @internal */
export function _resetClauseSpecCache_TESTING_ONLY(): void {
    SPEC_CACHE.clear();
    SPEC_LOAD_ERRORS.clear();
    NESTS_UNDER.clear();
}

/** THE live-stake rule (K4): a registration surfaces for NEW compositions
 *  while its registrant has not reclaimed the stake. The drawer's offer, the
 *  assembly-terms panel and the registry counts all read this one
 *  predicate. */
export function isLiveRegistration(row: { stakeWithdrawn: boolean }): boolean {
    return !row.stakeWithdrawn;
}

// ── Sync API (resolves against the loaded cache) ─────────────────────────────

/** Synchronous lookup — the cached spec of one clause key, or `undefined` if
 *  not loaded. Every read names the key the composition, agreement, order or
 *  attestation carries. The agreement format's provenance leaf
 *  (`PROVENANCE_LEAF_KEY`) is no clause and resolves to nothing here. */
export function getClauseSpec(clauseKey: string): ClauseSpecWithBlock | undefined {
    return SPEC_CACHE.get(norm(clauseKey));
}

/** Returns the permanent load error for one clause key, if any. */
export function getClauseSpecLoadError(clauseKey: string): string | undefined {
    return SPEC_LOAD_ERRORS.get(norm(clauseKey));
}

/** One loaded clause: its key, labeled by its spec's own `clauseId` and
 *  `version` (presentation — a reader shows them; nothing keys on them). */
export interface KnownClause {
    clauseKey: Hex;
    clauseId: string;
    version: number;
}

/** Every loaded clause, one entry per key. */
export function listKnownClauses(): readonly KnownClause[] {
    return Array.from(SPEC_CACHE.values(), (s) => ({ clauseKey: s.clauseKey, clauseId: s.clauseId, version: s.version }));
}

/** A cached spec as the SDK projection sees it: the off-chain spec plus the
 *  `block` hints the reference tooling collects the data by (design.article,
 *  design.scope, design.fills, checkout.catalogueFills, checkout.profileFills,
 *  checkout.catalogueMeasures, checkout.pricedLines, checkout.derives,
 *  checkout.timeWindow, checkout.endpoints).
 *  Another frontend may collect the data differently; both parties sign one
 *  `checkoutHash`, which either recomputes from the agreement alone. */
function toProjectionView(spec: ClauseSpecWithBlock): ProjectionSpecView {
    const hints: ProjectionHints = {};
    if (spec.block !== undefined) {
        hints.article = spec.block.design.article;
        if (spec.block.design.scope === "assembly") hints.scope = "assembly";
        if (spec.block.design.fills.length > 0) hints.designFills = spec.block.design.fills;
        if (spec.block.checkout.catalogueFills.length > 0) hints.catalogueFills = spec.block.checkout.catalogueFills;
        if (spec.block.checkout.profileFills.length > 0) hints.profileFills = spec.block.checkout.profileFills;
        if (Object.keys(spec.block.checkout.catalogueMeasures).length > 0) hints.catalogueMeasures = spec.block.checkout.catalogueMeasures;
        if (spec.block.checkout.pricedLines) hints.pricedLines = spec.block.checkout.pricedLines;
        if (Object.keys(spec.block.checkout.derives).length > 0) hints.derives = spec.block.checkout.derives;
        if (spec.block.checkout.timeWindow) hints.timeWindow = spec.block.checkout.timeWindow;
        if (spec.block.checkout.endpoints) hints.endpoints = spec.block.checkout.endpoints;
    }
    return { ...spec, hints };
}

/** The SDK projection seam (`SpecSource`), backed by this live registry cache.
 *  A stable singleton that reads the cache at call time, so it inherits the
 *  cache's degradation semantics exactly: `get` is undefined while a spec is
 *  unloaded (defaults skipped, validation skipped, field lookups fall back to
 *  data-key presence), and warms as `useClauseSpecs` hydrates. */
const SPEC_SOURCE: SpecSource = {
    get(clauseKey) {
        const spec = getClauseSpec(clauseKey);
        return spec ? toProjectionView(spec) : undefined;
    },
    list() {
        return Array.from(SPEC_CACHE.values(), toProjectionView);
    },
};

/** The live-cache `SpecSource` every SDK projection call site passes. */
export function specSource(): SpecSource {
    return SPEC_SOURCE;
}

/** The field name a clause nests under in the drawer, or null if top-level. */
export function clauseNestsUnder(clauseKey: string): string | null {
    return NESTS_UNDER.get(norm(clauseKey)) ?? null;
}

/** True if a clause is ASSEMBLY-SCOPED (`block.design.scope: "assembly"`) —
 *  a term of the COMPOSITION itself (a denomination pin, a dispute forum):
 *  composed once at the assembly level of the designer, folded into EVERY
 *  agreement at checkout so every party signs it. ANY registered clause
 *  declaring the scope participates — including one this codebase has never
 *  seen. False = agreement-scoped (the default): a per-order term. */
export function clauseIsAssemblyScoped(clauseKey: string): boolean {
    return getClauseSpec(clauseKey)?.block?.design.scope === "assembly";
}

/** The content fields (by name) the DESIGNER fills into the assembly
 *  assembly, read from the clause's own `block.design.fills` — the tailoring
 *  that adapts a generic clause to a specific application (a pinned consent
 *  document, a pinned denomination). The drawer exposes field editors
 *  exactly for these; their values survive into the published assembly.
 *  Empty for clauses the designer only selects (whose fields are transaction
 *  particulars, filled by the buyer at checkout) — and while the spec is
 *  uncached. ANY registered clause declaring fills participates — including
 *  one this codebase has never seen. A private field is never among them
 *  (`publicFillNames`). */
export function clauseDesignFills(clauseKey: string): readonly string[] {
    const spec = getClauseSpec(clauseKey);
    return spec ? publicFillNames(spec, spec.block?.design.fills) : [];
}

/** The names a fill list gives, less every private field of the spec's
 *  committed set (`fieldCarriesPrivate`): a designer's, catalog's or
 *  profile's value is pinned in plain text in a public document, so no
 *  editor is offered for a private field whatever the spec's `block` names.
 *  The SDK's sign gate refuses such a spec (`validateCommitmentAgreement`). */
function publicFillNames(spec: ClauseSpec, names: readonly string[] | undefined): readonly string[] {
    if (!names || names.length === 0) return [];
    const privateNames = new Set(spec.fields.filter(fieldCarriesPrivate).map((f) => f.name));
    return privateNames.size === 0 ? names : names.filter((name) => !privateNames.has(name));
}

/** The content fields (by name) filled per-item on the member's CATALOG
 *  (item master data: freight class, hazmat, cold-chain), read from the
 *  clause's own `block.checkout.catalogueFills`. Generic surfaces render a
 *  spec-driven authoring clause per such clause on the catalog item and
 *  fold the stored values onto the matching leaf at checkout. Empty for
 *  clauses with no catalog-filled fields — and while the spec is
 *  uncached. ANY registered clause declaring fills participates — including
 *  one this codebase has never seen. A private field is never among them
 *  (`publicFillNames`). */
export function clauseCatalogFills(clauseKey: string): readonly string[] {
    const spec = getClauseSpec(clauseKey);
    return spec ? publicFillNames(spec, spec.block?.checkout.catalogueFills) : [];
}

/** Every loaded clause identity with catalog-filled fields — the set a
 *  catalog item's authoring clause iterates. Derived from the live registry
 *  cache, never a bundled list; a newly registered product-property clause
 *  appears here with zero code change. */
export function listCatalogSourcedClauses(): readonly KnownClause[] {
    return listKnownClauses().filter((c) => clauseCatalogFills(c.clauseKey).length > 0);
}

/** The content fields (by name) filled ONCE on the member's PROFILE (the member's
 *  master data: a dim-weight divisor, a declared credential id), read from the
 *  clause's own `block.checkout.profileFills` — the seller-level sibling of
 *  `clauseCatalogFills` (item master data): catalog = what is sold,
 *  profile = who sells. The profile editor renders exactly these fields; other
 *  fields belong to other sources (designer fills, checkout derivation). Empty
 *  for clauses with no profile-filled fields — and while the spec is
 *  uncached. ANY registered clause declaring fills participates — including
 *  one this codebase has never seen. A private field is never among them
 *  (`publicFillNames`). */
export function clauseProfileFills(clauseKey: string): readonly string[] {
    const spec = getClauseSpec(clauseKey);
    return spec ? publicFillNames(spec, spec.block?.checkout.profileFills) : [];
}

/** Every loaded clause identity with profile-filled fields — the set the
 *  member-profile authoring clause iterates. Derived from the live registry
 *  cache, never a bundled list. */
export function listProfileSourcedClauses(): readonly KnownClause[] {
    return listKnownClauses().filter((c) => clauseProfileFills(c.clauseKey).length > 0);
}

/** The deep-link to a composed provider's OWN web UI, read from the clause's
 *  `block.design.composes.forumUrl` — the open-world replacement for a bundled
 *  clause-id→URL switch. Any clause that composes with a URL-only forum (a
 *  dispute-resolution provider like Kleros, or a never-seen
 *  `figaro-arbitration-<provider>`) declares its own forum URL in its spec and
 *  surfaces here with zero code change. Undefined when the clause composes with
 *  no forum, or its spec isn't loaded. */
export function composesForumUrl(clauseKey: string): string | undefined {
    return getClauseSpec(clauseKey)?.block?.design.composes?.forumUrl;
}

/** A PROCESS-LOG clause — a runtime TRANSFER ladder the responsible party
 *  advances (merchant/courier today; a supply chain runs the same structure at
 *  length — factory→truck→port→customs→…, every transfer attested onto the
 *  timeline). Classified by the clause's OWN declared article — the semantic
 *  axis — never by field shape: "has an enum" is NOT "is a lifecycle", because
 *  every committed-choice clause (modalities, any bounded category) carries an
 *  enum too. `coordination`-article clauses declare WHICH scenario everyone
 *  runs; `attestations`-article clauses attest the transfers that run it. A
 *  never-seen process-log clause participates by declaring the article. */
export function clauseIsProcessLog(clauseKey: string): boolean {
    return getClauseSpec(clauseKey)?.block?.design.article === "attestations";
}

// ── The marks a spec declares, held to its own fields ─────────────────────────
// A field's name carries no meaning to any code (docs/CLAUSES.md §
// "Clause-spec format"). A role a field plays is read from a mark the spec
// declares in its `block`, by the spec's own field names. Each reader below
// holds its mark to the spec's own fields: a mark that names a field the spec
// does not declare, one field twice, or a field of the wrong type marks
// nothing. A clause with no mark plays no role, whatever its fields are
// called. Undefined while the spec is uncached.

/** A field that names something in words: a `string` or an `enum` field. */
const namesInWords = (f: FieldSpec): boolean => f.type === "string" || f.type === "enum";

/** The content field that holds the order's modality, as the clause's spec
 *  marks it (`block.runtime.modality`). */
export function clauseModalityField(clauseKey: string): string | undefined {
    const spec = getClauseSpec(clauseKey);
    const field = spec?.block?.runtime.modality;
    if (!spec || !field) return undefined;
    return specMarkedFields(spec, [field])?.every(namesInWords) ? field : undefined;
}

/** The fields that name the governing law, the forum and the language, as
 *  the clause's spec marks them (`block.runtime.jurisdiction`). */
export function clauseJurisdiction(clauseKey: string): JurisdictionMark | undefined {
    const spec = getClauseSpec(clauseKey);
    const mark = spec?.block?.runtime.jurisdiction;
    if (!spec || !mark) return undefined;
    const names = [mark.law, mark.forum, mark.language].filter((n): n is string => n !== undefined);
    return specMarkedFields(spec, names)?.every(namesInWords) ? mark : undefined;
}

/** The section of a trade document the clause fills, as its spec declares
 *  it (`block.runtime.documentPart`). It names no field. */
export function clauseDocumentPart(clauseKey: string): string | undefined {
    return getClauseSpec(clauseKey)?.block?.runtime.documentPart ?? undefined;
}

/** The route's origin and destination fields, as the clause's spec marks
 *  them (`block.checkout.endpoints`), read through the SDK's one reading of
 *  the mark (`specEndpoints`). */
export function clauseEndpoints(clauseKey: string): EndpointsMark | undefined {
    const view = specSource().get(clauseKey as Hex);
    return view ? specEndpoints(view) : undefined;
}

/** The fields that hold an outside register's URI template and the
 *  identifier it is looked up by, as the clause's spec marks them
 *  (`block.checkout.registerLink`). The URI template is a `string` field of
 *  format `uri-template`, the identifier a `string` field. */
export function clauseRegisterLink(clauseKey: string): RegisterLinkMark | undefined {
    const spec = getClauseSpec(clauseKey);
    const mark = spec?.block?.checkout.registerLink;
    if (!spec || !mark) return undefined;
    const fields = specMarkedFields(spec, [mark.uri, mark.id]);
    if (!fields) return undefined;
    const [uri, id] = fields;
    return uri.type === "string" && uri.format === "uri-template" && id.type === "string" ? mark : undefined;
}

/** A committed clause of an agreement: its key and, unless withheld, its data. */
interface CommittedClause {
    clause: string;
    data?: unknown;
}

/** A committed value as text: a non-empty string, else undefined. */
function committedText(data: unknown, field: string | undefined): string | undefined {
    if (field === undefined || typeof data !== "object" || data === null) return undefined;
    const value = (data as Record<string, unknown>)[field];
    return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The order's committed modality: the value of the field the first clause
 *  that marks a modality holds. The raw value flows through, so a modality
 *  no one has seen is shown as committed. Undefined when no committed clause
 *  marks one, or its content is withheld. */
export function committedModality(clauses: readonly CommittedClause[]): string | undefined {
    for (const entry of clauses) {
        const field = clauseModalityField(entry.clause);
        if (field !== undefined) return committedText(entry.data, field);
    }
    return undefined;
}

/** The order's committed jurisdiction: the law, and the forum and the
 *  language when committed, from the first clause that marks a
 *  jurisdiction. Undefined when no committed clause marks one, its content
 *  is withheld, or it commits no law. */
export function committedJurisdiction(clauses: readonly CommittedClause[]): { law: string; forum?: string; language?: string } | undefined {
    for (const entry of clauses) {
        const mark = clauseJurisdiction(entry.clause);
        if (mark === undefined) continue;
        const law = committedText(entry.data, mark.law);
        if (law === undefined) return undefined;
        const forum = committedText(entry.data, mark.forum);
        const language = committedText(entry.data, mark.language);
        return { law, ...(forum !== undefined && { forum }), ...(language !== undefined && { language }) };
    }
    return undefined;
}

/** The clause's runtime ladder, as its spec marks it (`block.runtime.ladder`):
 *  the marked enum field's name, its ordered values (the value at index k is
 *  the event a party attests at stage k) and their labels. Null when the
 *  spec is not loaded, carries no mark, or its own fields contradict the mark
 *  (a field not declared, or not an enum field). An enum field with no mark
 *  is content, never a ladder. */
export function clauseLadderField(clauseKey: string): { name: string; values: readonly string[]; valueLabels?: Readonly<Record<string, string>> } | null {
    const spec = getClauseSpec(clauseKey);
    const name = spec?.block?.runtime.ladder;
    if (!spec || !name) return null;
    const [field] = specMarkedFields(spec, [name]) ?? [];
    return field?.type === "enum" ? { name: field.name, values: field.values, valueLabels: field.valueLabels } : null;
}

/**
 * The field set an attestation's content at `stage` is encoded from, read
 * by the clause key it names: `stages[stage]` where the spec declares it,
 * else the top-level fields. This is the SDK's `contentFieldsFor(spec, {
 * stage })`, the rule the proof program applies too, and it holds for every
 * attestation, a process-log clause's ladder events included. The encoder,
 * keep, publish, the evidence file and every decode read this one rule.
 * Null while the spec is not loaded.
 */
export function attestationContentFields(clauseKey: string, stage: number): readonly FieldSpec[] | null {
    const spec = getClauseSpec(clauseKey);
    return spec ? contentFieldsFor(spec, { stage }) : null;
}

/** Whether an attestation at `stage` is encoded over a declared stage set
 *  (`attestationContentFields` selects `stages[stage]`), so read through
 *  that stage's fields (`describeWitness`). */
export function attestationIsWitness(clauseKey: string, stage: number): boolean {
    const spec = getClauseSpec(clauseKey);
    return spec !== undefined && contentFieldsFor(spec, { stage }) !== spec.fields;
}

/** The WITNESS stages a clause declares — its `spec.stages` entries, each a
 *  runtime attestation whose content differs from the committed content (a
 *  temperature reading, measured grams, a detected band). Declaration IS the
 *  signal: any registered clause declaring `stages[N]` surfaces a runtime
 *  witness capability at N with a form generated from that stage's fields —
 *  including a clause this codebase has never seen. Empty for clauses that
 *  declare none (and while the spec is uncached). */
export function clauseWitnessStages(
    clauseKey: string,
): Array<{ stage: number; fields: readonly FieldSpec[] }> {
    const stages = getClauseSpec(clauseKey)?.stages;
    if (!stages) return [];
    // A parsed spec's keys are stage keys (`parseClauseSpec` refuses any
    // other), so each names a stage.
    return Object.entries(stages).map(([key, fields]) => ({ stage: stageOfKey(key) as number, fields }));
}

// ── Spec-derived reads ───────────────────────────────────────────────────────

/** The first enum field on a spec — the eventType ladder (merchant / courier)
 *  or the band set (proximity). Looks through enum and enum-typed array fields. */
function firstEnumField(spec: ClauseSpec | undefined): EnumFieldSpec | undefined {
    for (const field of spec?.fields ?? []) {
        if (field.type === "enum") return field;
        if (field.type === "array" && field.items.type === "enum") return field.items;
    }
    return undefined;
}

/** The enum field carrying `value` as a member — for labeling a raw value
 *  through its spec. Returns the enum (or array-of-enum item) field, or undefined. */
function enumFieldOf(field: FieldSpec): EnumFieldSpec | undefined {
    if (field.type === "enum") return field;
    if (field.type === "array" && field.items.type === "enum") return field.items;
    return undefined;
}

/** Label a raw enum value through its field's `valueLabels` — the spec is the
 *  SSoT for human-readable value display; falls back to the raw token when the
 *  spec declares no label (a never-labeled clause still renders). Internal —
 *  shared by the spec-derived readers below (`describeAttestation`,
 *  `renderFieldValues`) and by the capability deriver (the runtime action label). */
export function labelEnumValue(field: { valueLabels?: Readonly<Record<string, string>> } | null | undefined, value: string): string {
    return field?.valueLabels?.[value] ?? value;
}

/** Display text for a runtime attestation, read STRAIGHT from the clause spec:
 *  the title and the (labeled) enum value at `stage`. Callers pass DATA (the
 *  event's clause key + uint8 stage); no surface names a clause. Falls back to
 *  the short key + stage when the clause is unknown (not yet loaded).
 *  The agreement format's provenance leaf is described as such. */
export function describeAttestation(
    clauseKey: string,
    stage: number,
): { clauseTitle: string; eventLabel: string; eventCode: string } {
    // The agreement FORMAT's reserved leaf — the link from the order to the
    // assembly it instantiated — is told by comparing to the format constant,
    // never by a clause name; it has no spec.
    if (norm(clauseKey) === norm(PROVENANCE_LEAF_KEY)) {
        return { clauseTitle: "Assembly provenance", eventLabel: "provenance attested", eventCode: "provenance-leaf" };
    }
    const spec = getClauseSpec(clauseKey);
    if (!spec) return { clauseTitle: truncateHex(clauseKey, { head: 10, tail: 0 }), eventLabel: `stage ${stage}`, eventCode: `stage-${stage}` };
    // A DECLARED witness stage (spec.stages[stage]) is not a ladder ordinal —
    // labeling it through the committed enum would misread (e.g. a cold-chain
    // reading at stage 1 is not "refrigerated"). The witness's display name is
    // the clause's own title; its stable code is the stage number. A
    // process-log clause's stage within its ladder is an ordinal, so it is
    // named by its event code even where its content is a stage set's. A
    // declared stage past its last ordinal is a witness of its own
    // (`ladderLength` in `deriveProcessModelFromRuntime`), and the ladder
    // below has no value there: it is named `stage-<n>`, the same code.
    if (!clauseIsProcessLog(clauseKey) && attestationIsWitness(clauseKey, stage)) {
        return { clauseTitle: spec.title, eventLabel: spec.title, eventCode: `stage-${stage}` };
    }
    const ladder = firstEnumField(spec);
    const value = ladder?.values[stage];
    // eventLabel is the HUMANIZED display text (valueLabels); eventCode is the
    // STABLE raw enum value for targeting (data-testid / data-event-code), the
    // same split the capability rail uses (73d0e22) — the label can evolve
    // without breaking e2e.
    return {
        clauseTitle: spec.title,
        eventLabel: value ? labelEnumValue(ladder, value) : `stage ${stage}`,
        eventCode: value ?? `stage-${stage}`,
    };
}

/** A field's rendered contribution to a clause description: the field's display
 *  label (spec `label` → field name) and its selected value(s) rendered through
 *  the spec's `valueLabels` (raw token when no label is declared). Internal —
 *  consumers receive it structurally as `ClauseDescription.fields[]`. */
interface ClauseFieldDescription {
    name: string;
    label: string;
    values: string[];
}

/** A human description of a composed clause, derived ENTIRELY from its spec +
 *  data — the SSoT reader for display (drawer / canvas / checkout) and future
 *  analysis surfaces. Names no clause; an unknown (unloaded / permissionless)
 *  clause degrades to its short key + raw data. Only fields actually present in
 *  `data` are described. */
export interface ClauseDescription {
    clauseKey: string;
    title: string;
    fields: ClauseFieldDescription[];
    /** True when the described set declares a blinding field (`blinding:
     *  true`) and the data carries its value: a random value drawn so the
     *  set's fingerprint cannot be confirmed by guessing. It is no term, so
     *  `fields` never lists it; a surface says in words that the clause
     *  carries one. False for an unknown spec, whose raw data is listed. */
    blinded: boolean;
}


function renderFieldValues(field: FieldSpec, raw: unknown): string[] {
    const enumField = enumFieldOf(field);
    const label = (v: unknown) => labelEnumValue(enumField, String(v));
    // Array-of-object: one line per entry, its child values in declaration
    // order joined " · " (a consent document renders "Terms of Service · 1.0
    // · 0x… · ipfs://…") — read from the spec, no per-clause shape.
    if (field.type === "array" && field.items.type === "object") {
        const itemFields = field.items.fields;
        return (Array.isArray(raw) ? raw : [])
            .filter((item) => item != null && typeof item === "object")
            .map((item) => itemFields
                .map((child) => (item as Record<string, unknown>)[child.name])
                .filter((v) => v != null && v !== "")
                .map(String)
                .join(" · "))
            .filter((line) => line.length > 0);
    }
    if (Array.isArray(raw)) return raw.filter((v) => v != null && v !== "").map(label);
    if (raw == null || raw === "") return [];
    return [label(raw)];
}

/** Describe a composed clause from its spec + data — the one generic, identity-
 *  blind reader every display/analysis surface shares. */
export function describeClause(clauseKey: string, data: Record<string, unknown> | undefined): ClauseDescription {
    const spec = getClauseSpec(clauseKey);
    const d = data ?? {};
    if (!spec) {
        return {
            clauseKey,
            title: truncateHex(clauseKey, { head: 10, tail: 0 }),
            fields: rawFieldDescriptions(d),
            blinded: false,
        };
    }
    return { clauseKey, title: spec.title, ...describeFields(spec.fields, d) };
}

/** An unknown spec's data, described raw: each present key and its value. */
function rawFieldDescriptions(d: Record<string, unknown>): ClauseFieldDescription[] {
    return Object.entries(d)
        .map(([name, v]) => ({ name, label: name, values: Array.isArray(v) ? v.map(String) : v == null || v === "" ? [] : [String(v)] }))
        .filter((f) => f.values.length > 0);
}

/** One set of fields described through the spec: each present term, and
 *  whether the set's blinding value is present (it is no term, so it is
 *  never listed). */
function describeFields(
    specFields: readonly FieldSpec[],
    d: Record<string, unknown>,
): Pick<ClauseDescription, "fields" | "blinded"> {
    const fields: ClauseFieldDescription[] = [];
    let blinded = false;
    for (const field of specFields) {
        if (field.blinding === true) {
            blinded ||= d[field.name] !== undefined;
            continue;
        }
        const values = renderFieldValues(field, d[field.name]);
        if (values.length === 0) continue;
        fields.push({ name: field.name, label: field.label ?? field.name, values });
    }
    return { fields, blinded };
}

/** Describe a runtime WITNESS attestation's decoded content through its
 *  declared stage fields — the stage-selected sibling of `describeClause`
 *  (same shape, same value rendering). Falls back to raw key/value pairs when
 *  the clause or stage is unknown — an unknown witness still renders. */
export function describeWitness(
    clauseKey: string,
    stage: number,
    data: Record<string, unknown> | undefined,
): ClauseDescription {
    const spec = getClauseSpec(clauseKey);
    const stageFields = spec && declaredStageFields(spec, stage);
    const d = data ?? {};
    if (!spec || !stageFields) {
        return {
            clauseKey,
            title: spec?.title ?? truncateHex(clauseKey, { head: 10, tail: 0 }),
            fields: rawFieldDescriptions(d),
            blinded: false,
        };
    }
    return { clauseKey, title: spec.title, ...describeFields(stageFields, d) };
}

interface ClauseArticleEntry {
    clauseKey: Hex;
    clauseId: string;
    version: number;
    title: string;
    description: string;
}

export interface ClauseArticleGroup {
    article: string;
    label: string;
    clauses: readonly ClauseArticleEntry[];
}

/** THE single clause grouping — every loaded clause grouped by its
 *  `block.design.article` (the drawer heading), derived entirely from the
 *  specs. Articles appear in the order their first clause was loaded
 *  (chain/registration order); there is NO imposed sequence — no hardcoded
 *  article list, no alphabetical sort. Both the /clauses inventory and the
 *  designer drawer read this one function, so the two surfaces group clauses
 *  identically. Clauses that declare no article form one group with an empty
 *  article and label — rendered with no heading, never a placeholder. Sub-clause
 *  nesting is layered on top from `block.design.nestsUnder` (see
 *  `clauseNestsUnder`). */
export function groupClausesByArticle(): readonly ClauseArticleGroup[] {
    const byArticle = new Map<string, ClauseArticleEntry[]>();
    for (const spec of SPEC_CACHE.values()) {
        const article = spec.block?.design.article ?? "";
        const entry = { clauseKey: spec.clauseKey, clauseId: spec.clauseId, version: spec.version, title: spec.title, description: spec.description };
        const bucket = byArticle.get(article);
        if (bucket) bucket.push(entry);
        else byArticle.set(article, [entry]);
    }
    // Insertion order = load order; the Map preserves it. No sort, no enum.
    return Array.from(byArticle.entries()).map(([article, clauses]) => ({ article, label: article, clauses }));
}

/** Each entry of a map keyed by clause key, with the clause's cached spec. An
 *  entry whose spec is not loaded is left out: resolved-empty, never failed. */
export function entriesWithLoadedSpec<V>(
    byClauseKey: Readonly<Record<string, V>>,
): Array<{ clauseKey: string; value: V; spec: ClauseSpecWithBlock }> {
    return Object.entries(byClauseKey).flatMap(([clauseKey, value]) => {
        const spec = getClauseSpec(clauseKey);
        return spec ? [{ clauseKey, value, spec }] : [];
    });
}
