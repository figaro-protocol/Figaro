/**
 * projection.ts — from composed clauses to the canonical Agreement, and from
 * a design's orders to the process design. The deterministic projection
 * rules BOTH parties (and any second frontend) must reproduce byte-exactly,
 * because their outputs are hashed: `checkoutHash` (the merkle root the
 * commitment signs) and `processDesignHash` (process design identity).
 *
 * The SDK holds NO clause-spec cache. Every function takes a `SpecSource` —
 * the consumer's window onto the live the list of keys (clause kind)→IPFS spec set. A spec
 * that is not (yet) loaded returns `undefined` from `get`, and the
 * projection degrades exactly as the registry-reading frontend does: no
 * defaults injected, validation skipped for that clause, field lookups
 * fall back to data-key presence. Consumers that need strictness gate on
 * their cache being warm before projecting.
 *
 * Six `block` attributes are the reference tooling's rules for collecting
 * the data a party signs: `design.article` (`"denomination"`: the deploy-time
 * token fill),
 * `design.scope` (`"process-design"`: composed once for the whole design and folded
 * into every agreement at checkout), `design.fills` (the fields whose values
 * the DESIGNER composes into the process design; every other clause's process design
 * values are `{}` and its fields fill at checkout), and the `checkout` fills
 * (`catalogueFills` / `profileFills` / `catalogueMeasures` — which fields the
 * catalog and member-profile folds write). `parseProjectionHints` extracts
 * exactly those from a raw spec document; everything else in `block` is
 * presentation the SDK never reads. Whether a clause signs the empty anchor
 * `{}` is protocol, declared at the spec's top level (`emptyAnchor`), never
 * read from its article. No fingerprint function reads `block`:
 * `computeClauseKey` leaves it out, and `agreementHashOf`, `processDesignHashOf`
 * and `computeCheckoutHash` read clause keys and data only. Another frontend
 * may collect the data differently; both parties sign one `checkoutHash` over
 * one agreement, which either recomputes from the agreement alone. (A
 * field's `default` lives in the protocol half, outside `block`:
 * `withSpecDefaults` fills omitted fields from the spec, so the default lands
 * in the signed clause.)
 */

import { zeroAddress } from "viem";
import {
    canonicalize,
    computeCheckoutHash,
    isZeroBlindingValue,
    topologyLeafBytes,
    withholdClauseContent,
    type Agreement,
    type AgreementClause,
} from "./agreement.js";
import {
    agreementHashOf,
    assertClauseKeysAtOneLevel,
    assertNotReservedKey,
    resolveAuthoredClauseKeys,
    processDesignHashOf,
    foldedOrderClauses,
    processDesignFollows,
    deriveProcessDesignSlug,
    type ProcessDesign,
    type RegisteredAgreement,
    type ProcessDesignAgreement,
    type HydratedProcessDesign,
} from "./process.js";
import { fieldCarriesPrivate, fieldSetRuleErrors, formatValidationErrors, validateSignedContent, type ClauseSpec, type FieldSpec, type SpecParseError } from "./clauses/index.js";
import { generateSalt, isNewProcessId } from "./commitments.js";
import { ownValue } from "./clauses/fieldValue.js";
import { setOwnField } from "./safeJson.js";
import { hexEqual, errorMessage, isPlainRecord, isAddressHex, isBytes32Hex, type Address, type Commitment, type Hex } from "./types.js";

// ── The spec seam ───────────────────────────────────────────────────────────

/** The slice of a clause spec's `block` the reference tooling collects the
 *  data by — the phase-section attributes that steer which values it
 *  writes into the process design and the checkout folds, and which fields its
 *  quantity sources read, lifted out of the sectioned block. Another frontend may collect the data differently; no
 *  fingerprint function reads these. */
export interface ProjectionHints {
    /** The spec's `block.design.article` (e.g. `"attestations"`, `"denomination"`). */
    article?: string;
    /** The spec's `block.design.scope` — `"process-design"` marks a clause composed
     *  ONCE for the whole design (a term of the composition: a denomination
     *  pin, a dispute forum) and folded into EVERY agreement at checkout so
     *  every party signs it. Absent/`"agreement"` = the default: composed
     *  per-order, a term of one relationship. */
    scope?: string;
    /** The spec's `block.design.fills` — the content fields (by name) the
     *  DESIGNER authors into the process design (the tailoring: a pinned consent
     *  document, a pinned denomination); their values survive into the
     *  published process design. Absent/empty = the designer only selects the
     *  clause. */
    designFills?: readonly string[];
    /** The spec's `block.checkout.catalogueFills` — the content fields (by
     *  name) authored per-item on the member's CATALOG and folded onto the
     *  matching leaf at checkout. */
    catalogueFills?: readonly string[];
    /** The spec's `block.checkout.profileFills` — the content fields (by
     *  name) authored once on the member's PROFILE (the member's master data: a
     *  divisor, a declared credential id), folded onto the matching leaf at
     *  checkout. The profile sibling of `catalogueFills` (item master data). */
    profileFills?: readonly string[];
    /** The spec's `block.checkout.catalogueMeasures` — for each content field
     *  (by name) it lists, the catalog-item field it is read from and how the
     *  order's lines combine it (`CatalogueMeasure`). */
    catalogueMeasures?: Readonly<Record<string, CatalogueMeasure>>;
    /** The spec's `block.checkout.pricedLines` — the field that carries the
     *  order's priced lines and the role of each of its items' fields
     *  (`PricedLinesMark`). */
    pricedLines?: PricedLinesMark;
    /** The spec's `block.checkout.derives` — for each content field (by
     *  name) it lists, the rule the checkout computes it by and that rule's
     *  inputs (`CheckoutDerivation`). */
    derives?: Readonly<Record<string, CheckoutDerivation>>;
    /** The spec's `block.checkout.timeWindow` — which content field is the
     *  start of the clause's time window and which is its end
     *  (`TimeWindowMark`). */
    timeWindow?: TimeWindowMark;
    /** The spec's `block.checkout.endpoints` — which content field is the
     *  route's origin and which is its destination (`EndpointsMark`). */
    endpoints?: EndpointsMark;
    /** The spec's `block.checkout.dataSources` — the content field that
     *  names the processes whose data the clause grants access to
     *  (`specDataSources`). */
    dataSources?: string;
}

/** The mark a spec puts on its TIME WINDOW (`block.checkout.timeWindow`):
 *  the content field that holds the window's start and the one that holds
 *  its end, by the spec's own field names. A quantity source that bills by
 *  the window reads this mark, never the format or the order of the fields. */
export interface TimeWindowMark {
    start: string;
    end: string;
}

/** The mark a spec puts on its ROUTE's two endpoints
 *  (`block.checkout.endpoints`): the content field that holds the origin and
 *  the one that holds the destination, by the spec's own field names. A
 *  quantity source that bills by distance reads this mark, never the format
 *  or the order of the fields. */
export interface EndpointsMark {
    from: string;
    to: string;
}

/** The mark a spec puts on its PRICED LINES (`block.checkout.pricedLines`):
 *  the top-level array field that holds the order's lines, and which field
 *  of each line item plays each role. `quantity` (an `integer` field) and
 *  `unitPrice` (a `bigint` field, in the token's smallest unit) are
 *  required; `item` (the catalog item's id) and `name` (its name, both
 *  `string` fields) are optional, and a line carries only the roles the mark
 *  names. The field names are the spec's own: code reads the mark, never a
 *  field name (`specPricedLines`). */
export interface PricedLinesMark {
    field: string;
    quantity: string;
    unitPrice: string;
    item?: string;
    name?: string;
}

/** One input of a checkout derivation: a content field of the same clause,
 *  read after the catalog and profile folds (`{ field }`), or a measure read
 *  from the order's catalog items (`CatalogueMeasure`). */
export type DerivationInput = { field: string } | CatalogueMeasure;

/** A content field the checkout computes (`block.checkout.derives`): the
 *  rule, by its name in the open derivation registry
 *  (`registerCheckoutDerivation`), and the rule's inputs by the rule's own
 *  input names. */
export interface CheckoutDerivation {
    rule: string;
    inputs: Readonly<Record<string, DerivationInput>>;
}

/** One declared catalog measure: the catalog-item field (`from`, a field
 *  of the item a seller lists, e.g. its mass) and how an order's lines
 *  combine it into the clause field. `"sum"`: the item's value × the line's
 *  quantity, added over every line. `"single-unit"`: the item's value, only
 *  when the order is one unit (one line, quantity 1) — a measure that does
 *  not add across units, such as a packaged dimension. */
export interface CatalogueMeasure {
    from: string;
    combine: "sum" | "single-unit";
}

/** A clause spec as the projection sees it: the off-chain spec plus the
 *  hints the reference tooling collects the data by. */
export type ProjectionSpecView = ClauseSpec & { clauseKey: Hex; hints?: ProjectionHints };

/**
 * The consumer's window onto its loaded clause specs (the list of keys (clause kind) → IPFS).
 * A clause's identity is its KEY, `keccak256` of the canonical spec without
 * its `block` (`computeClauseKey`), so `get` reads one registration by key and nothing
 * reads a clause by name; `list` returns every spec the source surfaces, each
 * carrying its key. A spec's `clauseId` and `version` are presentation.
 */
export interface SpecSource {
    get(clauseKey: Hex): ProjectionSpecView | undefined;
    list(): readonly ProjectionSpecView[];
}

/** What `readBlockHints` returns: the hints of a well-formed `block`, or
 *  where it breaks the rule of `clause-spec.schema.json` and how. */
export type BlockHintsReading =
    | { ok: true; hints: ProjectionHints }
    | { ok: false; errors: SpecParseError[] };

/** The one reading of the design and checkout hints of a clause spec's
 *  `block` (the value under the spec's top-level `block`, sectioned by phase:
 *  design / checkout / runtime). An absent attribute is none; an attribute
 *  that is present and malformed is an error at its path under `path`, and no
 *  hints are returned: a reader refuses the spec, it never reads the rest of
 *  a `block` it could not read whole. `design` and its `article` are
 *  required. A catalog measure or a derivation that combines in a way this
 *  version does not know (`isKnownCombine`) is left out, never an error: the
 *  set is open. The part named for the phase after commit and the
 *  presentation attributes are not read here. */
export function readBlockHints(block: unknown, path = "$.block"): BlockHintsReading {
    const errors: SpecParseError[] = [];
    const hints = blockHints(block, path, errors);
    return hints === null ? { ok: false, errors } : { ok: true, hints };
}

/** `readBlockHints` over a raw spec document (`JSON.parse`d clause JSON): a
 *  document with no `block` has no hints. */
export function readProjectionHints(rawSpec: unknown): BlockHintsReading {
    const block = isPlainRecord(rawSpec) ? rawSpec.block : undefined;
    return block === undefined ? { ok: true, hints: {} } : readBlockHints(block);
}

/** The hints a raw spec document's `block` gives (`readProjectionHints`).
 *  Throws, naming each error by its path, when the `block` is malformed. */
export function parseProjectionHints(rawSpec: unknown): ProjectionHints {
    const read = readProjectionHints(rawSpec);
    if (!read.ok) {
        throw new Error(`clause spec block is malformed: ${formatValidationErrors(read.errors)}`);
    }
    return read.hints;
}

function blockHints(block: unknown, path: string, errors: SpecParseError[]): ProjectionHints | null {
    const fail = (at: string, message: string): null => {
        errors.push({ path: at, message });
        return null;
    };
    if (!isPlainRecord(block)) return fail(path, "block binding must be an object");
    const hints: ProjectionHints = {};

    const design = block.design;
    if (!isPlainRecord(design)) return fail(`${path}.design`, "design section is required and must be an object");
    if (!nonEmptyString(design.article)) {
        return fail(`${path}.design.article`, "article is required and must be a non-empty string (the drawer grouping heading)");
    }
    hints.article = design.article as string;
    if (design.scope !== undefined) {
        if (typeof design.scope !== "string" || !DESIGN_SCOPES.includes(design.scope)) {
            return fail(`${path}.design.scope`, 'scope must be "agreement" or "process-design" when present');
        }
        hints.scope = design.scope;
    }
    const fills = parseFillList(design.fills, `${path}.design.fills`, errors);
    if (fills === null) return null;
    if (fills.length > 0) hints.designFills = fills;

    const checkout = block.checkout;
    if (checkout === undefined) return hints;
    if (!isPlainRecord(checkout)) return fail(`${path}.checkout`, "checkout section must be an object when present");
    const at = (attribute: string): string => `${path}.checkout.${attribute}`;
    const present = (raw: unknown): boolean => raw !== undefined && raw !== null;

    const catalog = parseFillList(checkout.catalogueFills, at("catalogueFills"), errors);
    if (catalog === null) return null;
    if (catalog.length > 0) hints.catalogueFills = catalog;
    const profile = parseFillList(checkout.profileFills, at("profileFills"), errors);
    if (profile === null) return null;
    if (profile.length > 0) hints.profileFills = profile;
    const measures = parseCatalogueMeasures(checkout.catalogueMeasures, at("catalogueMeasures"), errors);
    if (measures === null) return null;
    if (Object.keys(measures).length > 0) hints.catalogueMeasures = measures;
    if (present(checkout.pricedLines)) {
        const priced = parsePricedLinesMark(checkout.pricedLines);
        if (!priced) return fail(at("pricedLines"), "pricedLines must name its field, quantity and unitPrice (and item and name, when present) as non-empty strings");
        hints.pricedLines = priced;
    }
    if (checkout.derives !== undefined) {
        const derives = parseCheckoutDerivations(checkout.derives);
        if (!derives) return fail(at("derives"), "derives must map each content field to { rule, inputs }, every input { field } or { from, combine }");
        if (Object.keys(derives).length > 0) hints.derives = derives;
    }
    if (present(checkout.timeWindow)) {
        const timeWindow = parseFieldNameMark(checkout.timeWindow, ["start", "end"]);
        if (!timeWindow) return fail(at("timeWindow"), "timeWindow must name its start and end as non-empty strings");
        hints.timeWindow = { start: timeWindow.start!, end: timeWindow.end! };
    }
    if (present(checkout.endpoints)) {
        const endpoints = parseFieldNameMark(checkout.endpoints, ["from", "to"]);
        if (!endpoints) return fail(at("endpoints"), "endpoints must name its from and to as non-empty strings");
        hints.endpoints = { from: endpoints.from!, to: endpoints.to! };
    }
    if (present(checkout.dataSources)) {
        if (!nonEmptyString(checkout.dataSources)) return fail(at("dataSources"), "dataSources must be a non-empty string or null when present");
        hints.dataSources = checkout.dataSources as string;
    }
    return hints;
}

/** A mark that names content fields by role: each required role names a
 *  field as a non-empty string, and each optional role does when present.
 *  Null when the value is not such an object. Whether the named fields exist
 *  with the types a role needs is the mark's reader's check against the
 *  spec's own fields (`specMarkedFields`). */
export function parseFieldNameMark(
    raw: unknown,
    required: readonly string[],
    optional: readonly string[] = [],
): Record<string, string | undefined> | null {
    if (!isPlainRecord(raw)) return null;
    const out: Record<string, string | undefined> = {};
    for (const role of [...required, ...optional]) {
        const value = raw[role];
        if (value === undefined && optional.includes(role)) continue;
        if (!nonEmptyString(value)) return null;
        out[role] = value as string;
    }
    return out;
}

/** A non-empty string, or undefined. */
function nonEmptyString(raw: unknown): string | undefined {
    return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

/** A `block.checkout.pricedLines` mark, or undefined when it is malformed:
 *  `field`, `quantity` and `unitPrice` are non-empty strings, and `item` and
 *  `name`, when present, are too. Whether the named fields exist, with the
 *  types their roles need, is `specPricedLines`'s check against the spec's
 *  own fields. */
function parsePricedLinesMark(raw: unknown): PricedLinesMark | undefined {
    if (!isPlainRecord(raw)) return undefined;
    const field = nonEmptyString(raw.field);
    const quantity = nonEmptyString(raw.quantity);
    const unitPrice = nonEmptyString(raw.unitPrice);
    if (!field || !quantity || !unitPrice) return undefined;
    if (raw.item !== undefined && !nonEmptyString(raw.item)) return undefined;
    if (raw.name !== undefined && !nonEmptyString(raw.name)) return undefined;
    return {
        field, quantity, unitPrice,
        ...(raw.item !== undefined && { item: raw.item as string }),
        ...(raw.name !== undefined && { name: raw.name as string }),
    };
}

/** A `block.checkout.derives` map, or undefined when it is malformed. An
 *  entry names its `rule` and an `inputs` map whose every input is
 *  `{ field }` or a catalog measure (`{ from, combine }`). An entry with an
 *  input that combines in a way this version does not know is left out; any
 *  other entry that cannot be read makes the map malformed. */
function parseCheckoutDerivations(raw: unknown): Readonly<Record<string, CheckoutDerivation>> | undefined {
    if (!isPlainRecord(raw)) return undefined;
    const out: Record<string, CheckoutDerivation> = {};
    for (const [field, entry] of Object.entries(raw)) {
        const parsed = field.length > 0 ? parseCheckoutDerivation(entry) : undefined;
        if (parsed) setOwnField(out, field, parsed);
        else if (!combinesInALaterWay(entry)) return undefined;
    }
    return out;
}

/** One derivation: its rule and its inputs, or undefined when any is malformed. */
function parseCheckoutDerivation(entry: unknown): CheckoutDerivation | undefined {
    if (!isPlainRecord(entry)) return undefined;
    const { rule, inputs } = entry;
    if (!nonEmptyString(rule) || !isPlainRecord(inputs)) return undefined;
    const parsed: Record<string, DerivationInput> = {};
    for (const [name, input] of Object.entries(inputs)) {
        const one = parseDerivationInput(input);
        if (name.length === 0 || !one) return undefined;
        setOwnField(parsed, name, one);
    }
    return { rule: rule as string, inputs: parsed };
}

/** Whether a derivation has an input that combines its catalog measure in a
 *  way this version does not know. */
function combinesInALaterWay(entry: unknown): boolean {
    if (!isPlainRecord(entry) || !isPlainRecord(entry.inputs)) return false;
    return Object.values(entry.inputs).some((input) => isPlainRecord(input)
        && nonEmptyString(input.combine) !== undefined && !isKnownCombine(input.combine));
}

/** One derivation input: `{ field }` alone, or a well-formed catalog measure. */
function parseDerivationInput(raw: unknown): DerivationInput | undefined {
    if (!isPlainRecord(raw)) return undefined;
    if (raw.field !== undefined) {
        const field = nonEmptyString(raw.field);
        return field && raw.from === undefined && raw.combine === undefined ? { field } : undefined;
    }
    const from = nonEmptyString(raw.from);
    if (!from || !isKnownCombine(raw.combine)) return undefined;
    return { from, combine: raw.combine };
}

/** A `catalogueMeasures` map: absent is `{}`; present, every entry names its
 *  catalog-item field (`from`) and how it combines, or the map is malformed
 *  (null, with the error pushed). An entry with a `combine` this version does
 *  not know is left out: the schema is open, so a later combinator never
 *  breaks an older reader. An entry under an empty key names no content
 *  field and is left out. */
function parseCatalogueMeasures(
    raw: unknown,
    path: string,
    errors: SpecParseError[],
): Readonly<Record<string, CatalogueMeasure>> | null {
    if (raw === undefined) return {};
    if (!isPlainRecord(raw)) {
        errors.push({ path, message: "must be an object mapping content field names to { from, combine } when present" });
        return null;
    }
    const out: Record<string, CatalogueMeasure> = {};
    for (const [field, entry] of Object.entries(raw)) {
        const where = `${path}.${field}`;
        const from = isPlainRecord(entry) ? nonEmptyString(entry.from) : undefined;
        if (!isPlainRecord(entry) || !from) {
            errors.push({ path: where, message: "must name the catalog-item field it is read from (a non-empty from)" });
            return null;
        }
        if (!nonEmptyString(entry.combine)) {
            errors.push({ path: `${where}.combine`, message: "combine must be a non-empty string" });
            return null;
        }
        if (field.length === 0 || !isKnownCombine(entry.combine)) continue;
        setOwnField(out, field, { from, combine: entry.combine });
    }
    return out;
}

/** A list of field names: absent is `[]`; present, an array of non-empty
 *  strings, or the list is malformed (null, with the error pushed). */
function parseFillList(raw: unknown, path: string, errors: SpecParseError[]): readonly string[] | null {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.some((f) => typeof f !== "string" || f.length === 0)) {
        errors.push({ path, message: "must be an array of non-empty field names when present" });
        return null;
    }
    return raw as string[];
}

/** Whether the spec lists `fieldName` in `block.design.fills`: the designer
 *  authors its value into the process design. The list says who fills the field
 *  and nothing of what it means; a reader that needs a role reads the mark
 *  for that role (the denomination pin reads the article and the scope
 *  beside the list, `specDenominationPinField`). */
export function specDeclaresDesignFill(spec: ProjectionSpecView, fieldName: string): boolean {
    return specDesignFills(spec).includes(fieldName);
}

/** Whether a clause spec declares ANY field as `private`-disposition, at any
 *  depth (`fieldCarriesPrivate`: a private field nested in an object or an
 *  array counts). A clause
 *  committing such a clause carries paid-edge plaintext that must never reach a
 *  public surface. Because the merkle leaf model withholds a WHOLE clause (never
 *  one field), a clause is treated as private if ANY of its fields is — the
 *  conservative direction (protect the private value; over-redact co-located
 *  public fields). Off-chain validation refuses to register a clause that mixes
 *  dispositions, so in practice this only ever fires on a fully-private clause. */
export function specHasPrivateField(spec: ProjectionSpecView): boolean {
    return spec.fields.some(fieldCarriesPrivate);
}

/** The PUBLIC-pin form of an agreement: every clause whose clause declares a
 *  `private`-disposition field is content-WITHHELD (its plaintext `data` replaced
 *  by the `dataHash` fingerprint), so a paid-edge value never lands on public
 *  IPFS or in a shareable audit bundle. The withheld clause contributes the
 *  IDENTICAL merkle leaf, so `checkoutHash` is unchanged and any reader still
 *  verifies the root and every public clause. Clauses whose clause is entirely
 *  public pass through as plaintext — that is the free coordination commons.
 *
 *  Withholding is FAIL-CLOSED on the spec: a clause is kept as plaintext ONLY
 *  when its spec is loaded AND declares no private field; a clause whose spec is
 *  NOT loaded is withheld. This is the safe direction — an unknown clause could be
 *  a permissionlessly-registered PRIVATE one, and positive-knowledge withholding
 *  (keep-unless-known-private) leaks its plaintext whenever the async spec cache
 *  is cold at pin time. That cold window is real on the RECEIVER re-pin leg: a
 *  seller re-pins an agreement it never composed (so never loaded the clause's
 *  spec through a disposition-aware input), and an offline-delivered payload fires
 *  the re-pin at app boot when the background spec loader has not completed. So the
 *  CALLER must WARM the specs for the agreement's clauses before projecting (see
 *  the reference frontend's `loadAgreementSpecs`); with the cache warm
 *  this fail-closed form is EXACT — private clauses withheld, public clauses
 *  kept — and the over-redaction that fail-closed would otherwise cause for cold
 *  public clauses (commerce) does not occur. If warming fails, the
 *  fail-closed default over-redacts (a public reader sees fingerprints) rather
 *  than leaking — the correct priority. The signed and counterparty-relayed forms
 *  keep full plaintext regardless — only the standalone public pin takes this form. */
export function publicForm(agreement: Agreement, specs: SpecSource): Agreement {
    return {
        ...agreement,
        clauses: agreement.clauses.map((clauseEntry) => {
            if (clauseEntry.data === undefined) return clauseEntry; // already withheld
            const spec = specs.get(clauseEntry.clause);
            const isPrivate = spec ? specHasPrivateField(spec) : true;
            return isPrivate ? withholdClauseContent(clauseEntry) : clauseEntry;
        }),
    };
}

/** The DESIGNER-authored field names of a clause (`block.design.fills`) —
 *  the tailoring that adapts a generic clause to a specific application
 *  (a pinned consent document, a pinned denomination). The process design
 *  keeps the designer's values for a clause declaring fills; every other
 *  clause's fields are transaction particulars, filled at checkout — the
 *  process design carries `{}` for it. Empty for clauses the designer only
 *  selects. */
export function specDesignFills(spec: ProjectionSpecView): readonly string[] {
    return spec.hints?.designFills ?? [];
}

/** True for process-log clauses (`block.design.article: "attestations"`):
 *  the runtime ladders a reference interface presents as a lifecycle. The
 *  article is presentation; what such a clause signs is read from its
 *  top-level `emptyAnchor`, never from this. */
export function specIsProcessLog(spec: ProjectionSpecView): boolean {
    return spec.hints?.article === "attestations";
}

/** True for a clause that binds the whole process design
 *  (`block.design.scope: "process-design"`) — a term of the composition itself (a
 *  denomination pin, a dispute forum), composed ONCE for the whole design and
 *  folded into EVERY agreement at checkout so every party signs it. Every other
 *  clause is agreement-scoped: a term of one relationship, composed per order. */
export function specIsProcessDesignScoped(spec: ProjectionSpecView): boolean {
    return spec.hints?.scope === "process-design";
}

/** The two values `block.design.scope` takes; a spec that declares none binds
 *  one agreement. */
const DESIGN_SCOPES: readonly string[] = ["agreement", "process-design"];

/** Throws when a composed clause declares a `block.design.scope` outside
 *  `"agreement"` and `"process-design"`: the composition never guesses where such a
 *  clause binds. */
function assertKnownScope(clauseKey: Hex, spec: ProjectionSpecView): void {
    const scope = spec.hints?.scope;
    if (scope !== undefined && !DESIGN_SCOPES.includes(scope)) {
        throw new Error(`${clauseLabel(clauseKey, spec)} declares design.scope "${scope}" — a scope is "agreement" or "process-design"`);
    }
}

/** The CATALOG-authored field names of a clause
 *  (`block.checkout.catalogueFills`) — content authored per-item on the
 *  member's catalog and folded onto the matching leaf at checkout. Empty
 *  for clauses with no catalog-authored fields. */
export function specCatalogFills(spec: ProjectionSpecView): readonly string[] {
    return spec.hints?.catalogueFills ?? [];
}

/** The PROFILE-authored field names of a clause
 *  (`block.checkout.profileFills`) — the member's master data, authored once on the
 *  member's profile (the sibling of the catalog's per-item data) and folded
 *  onto the matching leaf at checkout. Editors render exactly these fields;
 *  the fold folds only these values. Empty for clauses with no
 *  profile-authored fields. */
export function specProfileFills(spec: ProjectionSpecView): readonly string[] {
    return spec.hints?.profileFills ?? [];
}

/** The CATALOG MEASURES of a clause (`block.checkout.catalogueMeasures`) —
 *  each content field read from a catalog-item field and combined over the
 *  order's lines (`CatalogueMeasure`). Empty for clauses that declare none. */
export function specCatalogueMeasures(spec: ProjectionSpecView): Readonly<Record<string, CatalogueMeasure>> {
    return spec.hints?.catalogueMeasures ?? {};
}

/** The PRICED-LINES mark of a clause (`block.checkout.pricedLines`), when
 *  the spec's own fields bear it out: the marked field is a top-level array
 *  whose items are objects declaring the role fields, `quantity` as an
 *  `integer`, `unitPrice` as a `bigint`, and `item` and `name`, when marked,
 *  as `string` fields. A mark the fields contradict marks nothing, so no
 *  reader writes or reads lines the spec does not declare. Undefined for a
 *  clause with no mark. */
export function specPricedLines(spec: ProjectionSpecView): PricedLinesMark | undefined {
    const mark = spec.hints?.pricedLines;
    if (!mark) return undefined;
    const list = spec.fields.find((f) => f.name === mark.field);
    if (!list || list.type !== "array" || list.items.type !== "object") return undefined;
    const itemFields = list.items.fields;
    const has = (name: string | undefined, type: FieldSpec["type"]) =>
        name === undefined || itemFields.some((f) => f.name === name && f.type === type);
    if (!has(mark.quantity, "integer") || !has(mark.unitPrice, "bigint")) return undefined;
    if (!has(mark.item, "string") || !has(mark.name, "string")) return undefined;
    return mark;
}

/** The top-level fields a mark names, in the mark's order, when the spec
 *  declares each of them and no name appears twice; undefined when the
 *  spec's own fields contradict the mark. Each mark's reader then checks the
 *  types its role needs. It reads no field name of its own. */
export function specMarkedFields(spec: { readonly fields: readonly FieldSpec[] }, names: readonly string[]): FieldSpec[] | undefined {
    if (new Set(names).size !== names.length) return undefined;
    const found: FieldSpec[] = [];
    for (const name of names) {
        const field = spec.fields.find((f) => f.name === name);
        if (!field) return undefined;
        found.push(field);
    }
    return found;
}

/** The ROUTE mark of a clause (`block.checkout.endpoints`), when the spec's
 *  own fields bear it out: the origin and the destination are two distinct
 *  declared `string` fields. Undefined for a clause with no mark, or one
 *  its fields contradict. A reader that needs a standard for the values
 *  (the distance source's geohash) checks it over the committed values. */
export function specEndpoints(spec: ProjectionSpecView): EndpointsMark | undefined {
    const mark = spec.hints?.endpoints;
    if (!mark) return undefined;
    const fields = specMarkedFields(spec, [mark.from, mark.to]);
    return fields?.every((f) => f.type === "string") ? mark : undefined;
}

/** The DATA-SOURCES mark of a clause (`block.checkout.dataSources`): the
 *  content field that names the processes whose data the clause grants
 *  access to, when the spec declares it as an array of `bytes32-hex`
 *  strings (process ids). Undefined for a clause with no mark, or one its
 *  fields contradict. A buyer reads each named process's resolution before
 *  it signs, and a reader proves each disclosed leaf against those
 *  processes' `checkoutHash` (`readDataSources`). */
export function specDataSources(spec: ProjectionSpecView): string | undefined {
    const mark = spec.hints?.dataSources;
    if (!mark) return undefined;
    const [field] = specMarkedFields(spec, [mark]) ?? [];
    return field?.type === "array" && field.items.type === "string" && field.items.format === "bytes32-hex"
        ? mark
        : undefined;
}

/** The process ids each clause names through its data-sources mark
 *  (`specDataSources`), one entry per clause that carries the mark. A clause
 *  whose spec is not loaded, carries no mark, or whose marked value is not
 *  an array contributes nothing; a value that is not a `bytes32` hex string
 *  is skipped, never read as an id. */
export function readDataSources(
    clauseEntries: readonly { clause: Hex; data?: Record<string, unknown> }[],
    specs: SpecSource,
): { clause: Hex; sources: Hex[] }[] {
    // A value that is not a bytes32 hex string is skipped, never read as an id.
    return markedArrays(clauseEntries, specs, specDataSources, (field) => field).map(({ clause, values }) => ({
        clause,
        sources: values.filter(
            (v): v is Hex => typeof v === "string" && isBytes32Hex(v),
        ),
    }));
}

/** The DERIVED fields of a clause (`block.checkout.derives`): each declared
 *  content field the checkout computes, with its rule and inputs. A key the
 *  spec does not declare as a field is left out, and so is an entry whose
 *  input `{ field }` names no declared field. Empty for clauses that declare
 *  none. */
export function specCheckoutDerivations(spec: ProjectionSpecView): Readonly<Record<string, CheckoutDerivation>> {
    const declared = new Set(spec.fields.map((f) => f.name));
    return Object.fromEntries(
        Object.entries(spec.hints?.derives ?? {}).filter(([field, derivation]) =>
            declared.has(field)
            && Object.values(derivation.inputs).every((input) => !("field" in input) || declared.has(input.field))),
    );
}

/** The field of a clause that pins the COMPOSITION's denomination, or
 *  undefined. It reads three of the spec's hints (`spec.hints`, lifted from
 *  the `block` by `parseProjectionHints`): the scope is `"process-design"`
 *  (`block.design.scope`), the article is `"denomination"`
 *  (`block.design.article`), and exactly one of the fields listed in
 *  `block.design.fills` is a top-level `string` field of format
 *  `address-hex`. That field is the pin. It reads no field name and no clause
 *  id, so a stranger's clause filed under the denomination article pins
 *  under any field name.
 *
 *  The `block` is presentation and outside the clause key, so whoever serves
 *  the `block` decides whether a clause pins: a view with no hints, or one
 *  filed under another article, pins nothing. The sign gate's token check
 *  (`validateCommitmentAgreement`) and the reference seeding
 *  (`fillDeployTimeToken`) are the reference tooling's own, steered by it;
 *  the chain holds a process to the one token its commitments sign. */
export function specDenominationPinField(spec: ProjectionSpecView): string | undefined {
    if (!specIsProcessDesignScoped(spec) || spec.hints?.article !== "denomination") return undefined;
    const pins = spec.fields.filter((f) =>
        f.type === "string" && f.format === "address-hex" && specDeclaresDesignFill(spec, f.name));
    return pins.length === 1 ? pins[0]!.name : undefined;
}

/** An off-chain validation WARNING (never an error: the parser reads no
 *  `block`, and another frontend collects the data its own way) for the one
 *  construction that contradicts itself: a clause that signs the empty
 *  anchor (`emptyAnchor`) and also asks the reference tooling to pin content
 *  at DESIGN or CHECKOUT time (`design.fills` / `checkout.catalogueFills` /
 *  `checkout.profileFills` / `checkout.catalogueMeasures` /
 *  `checkout.derives`).
 *
 *  Such a clause's content arrives in LATER attestations, never in the
 *  agreement: the parties sign `{}`, and `validateCommitmentAgreement`
 *  refuses any other content for it. A fill declared on it turns that anchor
 *  into content, so the order is refused at the sign gate. The article plays
 *  no part: `emptyAnchor` alone is not warned (it is what a process-log
 *  clause declares, `figaro-merchant-process` and `figaro-courier-process`
 *  among them, with no fill list), and a fill list on a clause that signs
 *  content is the normal pattern (`figaro-utility-token`,
 *  `figaro-dimweight`, …). */
export function warnProcessLogFillsTrap(spec: ProjectionSpecView): readonly string[] {
    if (spec.emptyAnchor !== true) return [];
    const warnings: string[] = [];
    if (specDesignFills(spec).length > 0) {
        warnings.push(
            `${spec.clauseId}: the spec signs the empty anchor (emptyAnchor: its content arrives in later ` +
            `attestations, never in the agreement) but also declares block.design.fills. The pinned fields turn ` +
            `the signed {} into content, which validateCommitmentAgreement refuses for this clause. If this ` +
            `clause's content should be signed, drop emptyAnchor; otherwise drop the fill list.`,
        );
    }
    if (specCatalogFills(spec).length > 0 || specProfileFills(spec).length > 0
        || Object.keys(specCatalogueMeasures(spec)).length > 0
        || Object.keys(specCheckoutDerivations(spec)).length > 0) {
        warnings.push(
            `${spec.clauseId}: the spec signs the empty anchor (emptyAnchor: its content arrives in later ` +
            `attestations, never in the agreement) but also declares block.checkout.catalogueFills, profileFills, ` +
            `catalogueMeasures or derives. That checkout-filled content turns the signed {} into content, which ` +
            `validateCommitmentAgreement refuses for this clause. If this clause's content should be signed, drop ` +
            `emptyAnchor; otherwise drop the checkout fills.`,
        );
    }
    return warnings;
}

// ── Agreement projection ────────────────────────────────────────────────────

export interface OrderAgreement {
    agreement: Agreement;
    checkoutHash: `0x${string}`;
}

/** Fill fields the composing input omitted with the clause spec's OWN declared
 *  defaults (registry-sourced, never code-sourced). A clause that signs the
 *  empty anchor (`emptyAnchor`) stays untouched. The agreement is built from
 *  these values, and checkout pricing reads them, so a price is derived from
 *  what is signed. */
export function withSpecDefaults(
    specs: SpecSource,
    clauseKey: Hex,
    data: Record<string, unknown>,
): Record<string, unknown> {
    const spec = specs.get(clauseKey);
    if (!spec || spec.emptyAnchor === true) return data;
    let out = data;
    for (const field of spec.fields ?? []) {
        if (field.default !== undefined && ownValue(out, field.name) === undefined) {
            if (out === data) out = { ...data };
            out[field.name] = field.default;
        }
    }
    return out;
}

/** A fresh blinding value: 32 bytes from Web Crypto, as `bytes32-hex`.
 *  `generateSalt` is the one entropy source underneath, and it throws where
 *  Web Crypto is absent, so a guessable value is never returned. */
export function freshBlindingHex(): Hex {
    return `0x${generateSalt().toString(16).padStart(64, "0")}`;
}

/** Fill the blinding field of one set of fields (a clause's top-level
 *  `fields`, or one `stages[N]`) with a fresh value (`freshBlindingHex`),
 *  kept apart by where a value came from, never by the value itself.
 *
 *  Without `own`, every value of `values` is the filling party's own (a
 *  witness it collects, a set it builds from nothing): a value present is
 *  kept, and an absent one is drawn.
 *
 *  With `own`, `values` was folded from other sources too (a design's clause
 *  data, a catalog, a profile), and `own` is the filling party's own data for
 *  this set: the value `own` carries is kept, and any other is replaced by a
 *  fresh draw, so a value a design, a catalog or a profile published never
 *  stands in for the party's draw.
 *
 *  A set that declares no blinding field gains nothing. The code that
 *  collects a party's data calls it once, before the data is hashed; a
 *  builder and a hash function never do, so every rebuild of the same data
 *  reproduces the same fingerprint. */
export function withFreshBlinding(
    fields: readonly FieldSpec[],
    values: Record<string, unknown>,
    own?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
    let out = values;
    for (const field of fields) {
        if (field.blinding !== true) continue;
        const kept = ownValue(own === undefined ? out : own, field.name);
        if (kept !== undefined && ownValue(out, field.name) === kept) continue;
        if (out === values) out = { ...values };
        out[field.name] = kept ?? freshBlindingHex();
    }
    return out;
}

/** One clause's committed set with its blinding value drawn, read from the
 *  clause's spec by its key, as `withSpecDefaults` reads it. It always
 *  draws: a value `data` already carries, whoever put it there, is drawn
 *  over (`withFreshBlinding` with an empty `own`). A committed private set
 *  is hashed as a field tree whose every field takes a blinding value
 *  derived from this one (`clauseFieldBlinding`), and a field disclosed
 *  alone hands its value over; a seed carried into a second commitment
 *  would let anyone who saw that value confirm the same field there by
 *  guessing. So the draw happens once per draft, where the party's data is
 *  collected, and the draft keeps the result; it is never called again on a
 *  rebuild. A clause whose spec is not loaded is left as it is (the sign
 *  gate refuses it), and so is a clause that signs the empty anchor
 *  (`emptyAnchor`): its `{}` stays empty, and the sign gate refuses any
 *  other content for it. */
export function withClauseBlinding(
    specs: SpecSource,
    clauseKey: Hex,
    data: Record<string, unknown>,
): Record<string, unknown> {
    const spec = specs.get(clauseKey);
    if (!spec || spec.emptyAnchor === true) return data;
    return withFreshBlinding(spec.fields, data, {});
}

/** The name of the blinding field of a clause's committed set (`fields`), or
 *  undefined for a public set and for a clause that signs the empty anchor. */
function committedBlindingField(spec: ProjectionSpecView | undefined): string | undefined {
    if (!spec || spec.emptyAnchor === true) return undefined;
    return spec.fields.find((f) => f.blinding === true)?.name;
}

/** Whether a value can seed a field tree: 32 bytes of hex, never zero. A
 *  zero or absent value leaves the entry a draft the sign gate refuses
 *  (`blindingValueIssues`, `validateSignedContent`). */
function isDrawnSeed(value: unknown): boolean {
    return isBytes32Hex(value) && !isZeroBlindingValue(value);
}

/** A clause entry hashed as its spec's committed set asks: an entry whose
 *  committed set is private, and whose data carries the set's blinding value,
 *  gains `dataHashFormat: 2` and the blinding field's name, so `hashClauseData`
 *  builds its field tree (one leaf per field, each under a blinding value of
 *  its own) and one field can be disclosed alone (`discloseClauseField`).
 *  Every other entry is returned as it is: a public set keeps the fingerprint
 *  anyone reproduces from its published content, and a private set whose
 *  blinding value is not yet drawn is a draft the sign gate refuses. A clause
 *  whose spec is not loaded is left as it is, and the sign gate refuses it. */
export function withPrivateFieldTree(specs: SpecSource, clauseEntry: AgreementClause): AgreementClause {
    const blindingField = committedBlindingField(specs.get(clauseEntry.clause));
    if (blindingField === undefined || !isDrawnSeed(ownValue(clauseEntry.data, blindingField))) return clauseEntry;
    return { ...clauseEntry, dataHashFormat: 2, blindingField };
}

/**
 * Build the order's agreement and merkle tree from its complete clause map.
 * `clauses` is `{ [clauseKey]: fieldValues }` — the pinned process design's clauses,
 * valued for this order. Clauses are sorted by clause key so the pinned JSON
 * is deterministic; the merkle root sorts its own leaves, so order never
 * affects the hash.
 *
 * It names no clause, special-cases nothing, and re-implements no hashing.
 * The spec-driven steps: each clause spec's own declared field defaults
 * fill fields the composing input omitted, and a clause whose committed set
 * the spec declares private is hashed as a field tree (`withPrivateFieldTree`)
 * — the SPEC speaks, the code injects nothing of its own.
 */
export function buildOrderAgreement(
    buyer: `0x${string}`,
    seller: `0x${string}`,
    clauses: Readonly<Record<Hex, Record<string, unknown>>>,
    specs: SpecSource,
): OrderAgreement {
    const clauseEntries: AgreementClause[] = (Object.keys(clauses) as Hex[])
        .map((clause) => withPrivateFieldTree(specs, { clause, data: withSpecDefaults(specs, clause, clauses[clause] ?? {}) }))
        .sort((a, b) => (a.clause < b.clause ? -1 : a.clause > b.clause ? 1 : 0));

    const agreement: Agreement = { version: "a1", buyer, seller, clauses: clauseEntries };
    return { agreement, checkoutHash: computeCheckoutHash(agreement) };
}

/** A single off-chain validation issue found before signing: which clause (its key, or
 *  "(merkle)"), which field path, and what's wrong. */
export interface CommitmentAgreementIssue {
    clause: string;
    path: string;
    message: string;
}

/** A clause's human label — the loaded spec's own `clauseId`, else the key. */
function clauseIdOrKey(clause: string, specs: SpecSource): string {
    return isBytes32Hex(clause) ? (specs.get(clause)?.clauseId ?? clause) : clause;
}

/** An address-valued leaf, or undefined when the clause carries none (a
 *  withheld clause, an unloaded spec, a malformed value — each already an
 *  off-chain validation failure of its own where the field is required). */
function addressLeaf(clauseEntry: AgreementClause | undefined, field: string): `0x${string}` | undefined {
    const value = ownValue(clauseEntry?.data, field);
    return isAddressHex(value) ? value : undefined;
}

/** The clause carrying the COMPOSITION's denomination pin, and its pin
 *  field: the first carried clause whose spec declares one
 *  (`specDenominationPinField`). */
function denominationPin(
    agreement: Agreement,
    specs: SpecSource,
): { clauseEntry: AgreementClause; field: string } | undefined {
    for (const clauseEntry of agreement.clauses) {
        const spec = specs.get(clauseEntry.clause);
        const field = spec ? specDenominationPinField(spec) : undefined;
        if (field) return { clauseEntry, field };
    }
    return undefined;
}

/** One order the design gives a registered agreement: its clause bag, keyed
 *  by the clause keys (lowercased) an order instantiating it must carry. */
interface DesignOrderBag {
    clauses: Record<string, Record<string, unknown>>;
    /** The number of entries the design's entry follows: the number of
     *  orders its order's topology leaf names, one order hash for each. */
    edges: number;
}

/** The clause bags a design gives the order an agreement instantiates: one
 *  per process design agreement binding the registered agreement the provenance
 *  names — the process design walk's own fold (`foldedOrderClauses`, which
 *  refuses a clause key at two levels) and the number of entries that entry
 *  follows. */
function designClauseBags(
    design: HydratedProcessDesign,
    agreementHash: Hex,
): DesignOrderBag[] {
    return design.processDesign.agreements
        .filter((entry) => hexEqual(entry.agreementHash, agreementHash))
        .map((entry) => ({
            clauses: Object.fromEntries(Object.entries(foldedOrderClauses(design, entry))
                .map(([key, values]) => [key.toLowerCase(), values])),
            edges: processDesignFollows(entry).length,
        }));
}

/** Every designer value the agreement's clauses do not carry as the design
 *  gives it, against one clause bag of the design: for each clause whose spec
 *  declares `block.design.fills`, each such field the design SETS must arrive
 *  unchanged. A field the design leaves unset is a party's to fill. A clause
 *  whose content is withheld (`dataHash`) cannot show its designer values, so
 *  it fails whenever the design sets one. */
function designerValueIssues(
    agreement: Agreement,
    bag: Record<string, Record<string, unknown>>,
    specs: SpecSource,
): CommitmentAgreementIssue[] {
    const issues: CommitmentAgreementIssue[] = [];
    for (const clauseEntry of agreement.clauses) {
        const spec = specs.get(clauseEntry.clause);
        if (!spec) continue;
        const designed = bag[clauseEntry.clause.toLowerCase()];
        for (const field of specDesignFills(spec)) {
            const value = ownValue(designed, field);
            if (value === undefined) continue;
            if (clauseEntry.data === undefined) {
                issues.push({
                    clause: clauseEntry.clause,
                    path: field,
                    message: `the clause's content is withheld, so the designer's value cannot be shown unchanged`,
                });
                continue;
            }
            if (canonicalize(ownValue(clauseEntry.data, field) ?? null) !== canonicalize(value)) {
                issues.push({
                    clause: clauseEntry.clause,
                    path: field,
                    message: `the agreement carries ${canonicalize(clauseEntry.data[field] ?? null)}; the designer's value is ${canonicalize(value)}, and a buyer or a seller never changes it`,
                });
            }
        }
    }
    return issues;
}

/** The design check: the agreement names, in its provenance leaf, the
 *  registered agreement and the process design it instantiates; `design` is that
 *  process design, hydrated (each registered agreement read and verified against
 *  its key). The design must be the one the provenance names, and every
 *  designer value must arrive unchanged in one of the orders the design
 *  gives that registered agreement. `null` is "no design in hand": an
 *  agreement naming a design then fails, because its designer values cannot
 *  be checked. */
function designIssues(
    agreement: Agreement,
    specs: SpecSource,
    design: HydratedProcessDesign | null,
): CommitmentAgreementIssue[] {
    const provenance = agreement.provenance;
    // A provenance that is not two 32-byte keys does not encode: the merkle
    // check reports it.
    if (provenance !== undefined && !(isBytes32Hex(provenance.agreementHash) && isBytes32Hex(provenance.processDesignHash))) return [];
    if (design == null) {
        return provenance === undefined ? [] : [{
            clause: "(provenance)",
            path: "processDesignHash",
            message: `the agreement instantiates process design ${provenance.processDesignHash}, which was not read, so its designer values cannot be checked`,
        }];
    }
    if (provenance === undefined) {
        return [{ clause: "(provenance)", path: "processDesignHash", message: `the agreement names no design, so its designer values cannot be checked` }];
    }
    let processDesignHash: Hex;
    try {
        processDesignHash = processDesignHashOf(design.processDesign);
    } catch (cause) {
        return [{ clause: "(provenance)", path: "processDesignHash", message: `the design does not hash: ${errorMessage(cause)}` }];
    }
    if (!hexEqual(processDesignHash, provenance.processDesignHash)) {
        return [{
            clause: "(provenance)",
            path: "processDesignHash",
            message: `the agreement instantiates process design ${provenance.processDesignHash}; the design read is ${processDesignHash}`,
        }];
    }
    let bags: DesignOrderBag[];
    try {
        bags = designClauseBags(design, provenance.agreementHash);
    } catch (cause) {
        return [{ clause: "(provenance)", path: "agreementHash", message: `the design cannot be read: ${errorMessage(cause)}` }];
    }
    if (bags.length === 0) {
        return [{
            clause: "(provenance)",
            path: "agreementHash",
            message: `process design ${provenance.processDesignHash} binds no registered agreement ${provenance.agreementHash}`,
        }];
    }
    // The order matches one of the design's orders for that registered
    // agreement — every clause carried, no clause beyond them, every designer
    // value unchanged, and as many orders followed as that entry follows
    // entries; report against the first when it matches none. The edges are
    // held by number only: an order hash depends on its order's parties,
    // payment and salt, which no design carries, so which orders the edges
    // name is the signer's own reading of the process.
    // Carried is a check on KEYS alone: a withheld clause (`dataHash`), a
    // clause whose spec is not loaded and a value-free clause (a process-log
    // clause's empty anchor) each count, so an order never names a design it
    // does not carry. The converse is a check on keys too: a clause the
    // design does not compose — under any key, registered or not, with
    // content or withheld — is a term the signer never selected, so it is
    // refused whatever it carries.
    const carried = new Set(agreement.clauses.map((s) => s.clause.toLowerCase()));
    const named = `process design ${deriveProcessDesignSlug(provenance.processDesignHash)} (${provenance.processDesignHash})`;
    let first: CommitmentAgreementIssue[] | undefined;
    for (const bag of bags) {
        const composed = new Set(Object.keys(bag.clauses));
        const found: CommitmentAgreementIssue[] = [...composed]
            .filter((clause) => !carried.has(clause))
            .map((clause) => ({
                clause,
                path: "clause",
                message: `the order does not carry this clause, which ${named} composes for registered agreement ${provenance.agreementHash}`,
            }));
        for (const clause of carried) {
            if (composed.has(clause)) continue;
            found.push({
                clause,
                path: "clause",
                message: `the order carries this clause, which ${named} does not compose for registered agreement ${provenance.agreementHash}`,
            });
        }
        found.push(...designerValueIssues(agreement, bag.clauses, specs));
        // An absent or malformed topology leaf is the topology check's to
        // report (`topologyIssues`).
        if (Array.isArray(agreement.follows) && agreement.follows.length !== bag.edges) {
            found.push({
                clause: "(topology)",
                path: "follows",
                message: `the order follows ${agreement.follows.length} order(s); the design gives this entry of ${named} ${bag.edges}`,
            });
        }
        if (found.length === 0) return [];
        first ??= found;
    }
    return first ?? [];
}

/** Every blinding value a design's clause data carries, by clause key
 *  (lowercased) and field: the process design's own clause data, each entry's
 *  fills and each registered agreement's clauses. A design is public and the
 *  same in every order, so any such value blinds nothing. A clause whose spec
 *  is not loaded is passed over (the agreement's own check refuses it). */
function designBlindingValues(design: HydratedProcessDesign, specs: SpecSource): Map<string, Map<string, unknown>> {
    const found = new Map<string, Map<string, unknown>>();
    const scan = (bag: Readonly<Record<string, Record<string, unknown>>> | undefined) => {
        for (const [clauseKey, data] of Object.entries(bag ?? {})) {
            const spec = specs.get(clauseKey as Hex);
            if (!spec || data === null || typeof data !== "object") continue;
            for (const field of spec.fields) {
                if (field.blinding !== true || ownValue(data, field.name) === undefined) continue;
                const key = clauseKey.toLowerCase();
                if (!found.has(key)) found.set(key, new Map());
                found.get(key)!.set(field.name, data[field.name]);
            }
        }
    };
    scan(design.processDesign.processDesignClauses);
    for (const entry of design.processDesign.agreements) scan(entry.clauses);
    for (const registered of Object.values(design.agreements ?? {})) scan(registered?.clauses);
    return found;
}

/** The design's blinding values, refused: one issue per value the design's
 *  clause data carries for a blinding field, and one more where the
 *  agreement carries that very value. A design published by anyone could
 *  carry one, and the party's own draw must stand there instead. */
function designBlindingIssues(
    agreement: Agreement,
    specs: SpecSource,
    design: HydratedProcessDesign,
): CommitmentAgreementIssue[] {
    const issues: CommitmentAgreementIssue[] = [];
    const designed = designBlindingValues(design, specs);
    for (const [clause, fields] of designed) {
        for (const [field, value] of fields) {
            issues.push({
                clause,
                path: field,
                message: `the design's clause data carries a value for the blinding field (${canonicalize(value ?? null)}); a design is public and the same in every order, so the value blinds nothing — do not sign under a design that carries one`,
            });
            const entry = agreement.clauses.find((c) => c.clause.toLowerCase() === clause);
            if (entry?.data === undefined || canonicalize(entry.data[field] ?? null) !== canonicalize(value ?? null)) continue;
            issues.push({
                clause,
                path: field,
                message: "the agreement's blinding value equals the value the design carries, which is public; the party that fills the private set draws its own (withFreshBlinding)",
            });
        }
    }
    return issues;
}

/** The topology check: an agreement built from a design (it names one in its
 *  provenance leaf) carries its topology leaf, an empty list for a root, and
 *  any topology an agreement carries is well formed — a list of 32-byte
 *  order hashes, none named twice (`topologyLeafBytes`). A commitment that
 *  opens a process (`processId` zero) follows no order: the orders a leaf
 *  names are orders of the process the order joins, and an order that opens
 *  one has none before it. The number of edges against the design's entry
 *  is the design check's (`designIssues`); which orders the edges name is the
 *  counter-signer's own read (`followedOrderIssues`). */
function topologyIssues(agreement: Agreement, commitment: Commitment): CommitmentAgreementIssue[] {
    if (agreement.follows === undefined) {
        return agreement.provenance === undefined ? [] : [{
            clause: "(topology)",
            path: "follows",
            message: "the agreement instantiates a design but carries no topology leaf — write the orders it follows, [] for the root",
        }];
    }
    try {
        topologyLeafBytes(agreement.follows);
    } catch (cause) {
        return [{ clause: "(topology)", path: "follows", message: errorMessage(cause) }];
    }
    if (isNewProcessId(commitment.processId) && agreement.follows.length > 0) {
        return [{
            clause: "(topology)",
            path: "follows",
            message: `the commitment opens a process (processId zero), and an order that opens a process follows no order; this one names ${agreement.follows.length}`,
        }];
    }
    return [];
}

/** The counter-signer's own read of one order an agreement's topology leaf
 *  names: the process the chain records it in (`OrderCommitted.processId`),
 *  and its agreement, checked by the reader against the order's committed
 *  `checkoutHash` (null when the reader could not read or check it). An
 *  order the chain does not record is no read at all: the caller leaves it
 *  out. */
export interface FollowedOrderRead {
    orderHash: Hex;
    processId: Hex;
    agreement: Agreement | null;
}

/**
 * The counter-signer's check of the orders an agreement follows against the
 * process design it names, over the counter-signer's own reads (`followed`).
 * The pure sign gate holds the topology leaf's form and its number of edges
 * (`validateCommitmentAgreement`); this check needs the chain, so it sits
 * with the party that reads it, before that party signs: the seller at
 * accept, once the orders before its own are committed.
 *
 * An order instantiates a design entry of the registered agreement its
 * provenance names that follows as many entries as its leaf names orders.
 * For that entry, each order the leaf names, in the entry's order: is
 * recorded on the chain (a read in `followed`), in the process the
 * commitment joins (`processId`), and its agreement, read and checked, names
 * the same process design and the registered agreement of the entry the design
 * entry follows at that place. The first entry every edge matches passes;
 * when none does, the first entry's issues are returned. An agreement with
 * no provenance or no topology leaf, a design not in hand, and an agreement
 * no entry matches by count are the sign gate's to refuse, and return no
 * issue here.
 */
export function followedOrderIssues(
    agreement: Agreement,
    commitment: Commitment,
    design: HydratedProcessDesign | null,
    followed: readonly FollowedOrderRead[],
): CommitmentAgreementIssue[] {
    const provenance = agreement.provenance;
    const follows = agreement.follows;
    if (!provenance || !Array.isArray(follows) || design == null) return [];
    const entries = design.processDesign.agreements;
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const candidates = entries.filter((entry) =>
        hexEqual(entry.agreementHash, provenance.agreementHash)
        && processDesignFollows(entry).length === follows.length);
    let first: CommitmentAgreementIssue[] | undefined;
    for (const entry of candidates) {
        const found: CommitmentAgreementIssue[] = [];
        processDesignFollows(entry).forEach((parentId, i) => {
            const edge = follows[i]!;
            const issue = (message: string) => found.push({ clause: "(topology)", path: `follows.${i}`, message });
            const read = followed.find((r) => hexEqual(r.orderHash, edge));
            if (!read) return issue(`the order follows ${edge}, which the chain records as no committed order`);
            if (!hexEqual(read.processId, commitment.processId)) {
                return issue(`the order follows ${edge}, committed in process ${read.processId}; this commitment joins process ${commitment.processId}`);
            }
            const parentAgreement = read.agreement;
            if (!parentAgreement?.provenance) {
                return issue(`the order follows ${edge}, whose agreement was not read, so its place in the design cannot be checked`);
            }
            if (!hexEqual(parentAgreement.provenance.processDesignHash, provenance.processDesignHash)) {
                return issue(`the order follows ${edge}, which instantiates process design ${parentAgreement.provenance.processDesignHash}; this order instantiates ${provenance.processDesignHash}`);
            }
            const parentEntry = byId.get(parentId);
            if (!parentEntry || !hexEqual(parentEntry.agreementHash, parentAgreement.provenance.agreementHash)) {
                return issue(`the order follows ${edge}, which instantiates registered agreement ${parentAgreement.provenance.agreementHash}; the design's entry follows ${parentId} at this place, which binds ${parentEntry?.agreementHash ?? "no registered agreement"}`);
            }
        });
        if (found.length === 0) return [];
        first ??= found;
    }
    return first ?? [];
}

/** The private set's rules (`fieldSetRuleErrors`, the parser's own),
 *  re-checked over the spec view in hand, its committed set and each stage:
 *  a view built without `parseClauseSpec` may hold a private set with no
 *  blinding field, which nothing would then draw. One issue per broken rule. */
function setRuleIssues(clause: string, spec: ProjectionSpecView): CommitmentAgreementIssue[] {
    const errors = [
        ...fieldSetRuleErrors(spec.fields, "$.fields"),
        ...Object.entries(spec.stages ?? {}).flatMap(([stage, fields]) => fieldSetRuleErrors(fields, `$.stages.${stage}`)),
    ];
    return errors.map((e) => ({
        clause,
        path: e.path,
        message: `the clause's spec breaks the private set's rules: ${e.message}; do not sign this clause — use a spec that parses (parseClauseSpec)`,
    }));
}

/** The data-hash format of a clause entry, held to its spec: a private
 *  committed set's entry is hashed as a field tree (`dataHashFormat: 2`)
 *  seeded by the spec's own blinding field, and a public set's entry carries
 *  no format. One issue at most. */
function fieldTreeIssues(clauseEntry: AgreementClause, spec: ProjectionSpecView): CommitmentAgreementIssue[] {
    const expected = committedBlindingField(spec);
    const carried = clauseEntry.dataHashFormat === undefined && clauseEntry.blindingField === undefined ? 1 : clauseEntry.dataHashFormat;
    if (expected === undefined && carried !== 1) {
        return [{
            clause: clauseEntry.clause,
            path: "dataHashFormat",
            message: "the clause's committed set is public, so its data hash is keccak256 of its canonical bytes, which anyone reproduces from the published content; build the entry from its spec (buildOrderAgreement) before signing",
        }];
    }
    // A private set whose blinding value is absent or malformed is refused by
    // its content's own check (`validateSignedContent`, `blindingValueIssues`);
    // its entry cannot be a field tree until the value is drawn.
    if (expected !== undefined && carried !== 2 && isDrawnSeed(clauseEntry.data?.[expected])) {
        return [{
            clause: clauseEntry.clause,
            path: "dataHashFormat",
            message: "the clause's committed set is private, so its data hash is the hash of its field tree (dataHashFormat 2), from which one field is disclosed alone; build the entry from its spec with its blinding value drawn (withClauseBlinding, buildOrderAgreement) before signing",
        }];
    }
    if (expected !== undefined && carried === 2 && clauseEntry.blindingField !== expected) {
        return [{
            clause: clauseEntry.clause,
            path: "blindingField",
            message: `the clause entry names ${String(clauseEntry.blindingField)} as its blinding field, and its spec names ${expected}; build the entry from its spec (buildOrderAgreement) before signing`,
        }];
    }
    return [];
}

/** The private fields of a clause's committed set that its `block` names in
 *  a list another actor fills. A designer's, catalog's or profile's value is
 *  pinned in plain text in a public document (the process design, the
 *  catalog, the member profile), so a private field named in
 *  `block.design.fills`, `block.checkout.catalogueFills` or
 *  `block.checkout.profileFills` is refused: its value is no longer private.
 *  A field counts as private when it or a field nested in it is
 *  (`fieldCarriesPrivate`). The blinding field is held to two lists more,
 *  `block.checkout.catalogueMeasures` and `block.checkout.derives`: a value
 *  read from a public catalog, or computed from values the parties fill, is
 *  the same in every order, so it blinds nothing. One issue per field and
 *  list. */
export function namedPrivateFieldIssues(clause: string, spec: ProjectionSpecView): CommitmentAgreementIssue[] {
    const fillLists: [string, readonly string[]][] = [
        ["block.design.fills", specDesignFills(spec)],
        ["block.checkout.catalogueFills", specCatalogFills(spec)],
        ["block.checkout.profileFills", specProfileFills(spec)],
    ];
    const blindingLists: [string, readonly string[]][] = [
        ...fillLists,
        ["block.checkout.catalogueMeasures", Object.keys(specCatalogueMeasures(spec))],
        ["block.checkout.derives", Object.keys(specCheckoutDerivations(spec))],
    ];
    const issues: CommitmentAgreementIssue[] = [];
    for (const field of spec.fields) {
        if (field.blinding === true) {
            for (const [list, names] of blindingLists) {
                if (!names.includes(field.name)) continue;
                issues.push({
                    clause,
                    path: field.name,
                    message: `the clause's spec names its blinding field in ${list}, so the value is public and the same in every order; do not sign this clause — use a spec whose blinding field the party that fills the private set draws`,
                });
            }
            continue;
        }
        if (!fieldCarriesPrivate(field)) continue;
        for (const [list, names] of fillLists) {
            if (!names.includes(field.name)) continue;
            issues.push({
                clause,
                path: field.name,
                message: `clause ${spec.clauseId} names its private field ${field.name} in ${list}, whose values are pinned in plain text in a public document, so the value would not stay private; do not sign this clause — use a spec that leaves its private fields to the party that fills the private set`,
            });
        }
    }
    return issues;
}

/** Refuse clause values that a document pinned in public may not carry.
 *  `byClause` is clause key → field → value, the shape a process design,
 *  a registered agreement, a catalog item and a member profile carry. The
 *  call throws, naming `document`, when a value belongs to a field whose
 *  spec marks it `private` (`fieldCarriesPrivate`), to a blinding field, or
 *  to a clause whose spec is not loaded: whether that value is private
 *  cannot be read, so it is treated as private. A value under a name the
 *  spec does not declare is refused when the clause has a private field.
 *  A field with no
 *  disposition is public. A clause that carries no value passes whatever
 *  its spec. Every publish of the reference frontend calls it before its
 *  pin, so a value that bypassed an editor is never pinned. */
export function assertPublicClauseValues(
    byClause: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
    specs: SpecSource,
    document: string,
): void {
    const reasons: string[] = [];
    for (const [clauseKey, values] of Object.entries(byClause)) {
        const names = Object.keys(values ?? {});
        if (names.length === 0) continue;
        const spec = specs.get(clauseKey as Hex);
        if (!spec) {
            reasons.push(`clause ${clauseKey} carries values, but its spec could not be read, so it is not known whether they are private`);
            continue;
        }
        for (const name of names) {
            const field = spec.fields.find((f) => f.name === name);
            if (!field) {
                // A value the spec does not declare: private when its clause is.
                if (specHasPrivateField(spec)) reasons.push(`clause ${spec.clauseId} is private and carries a value under ${name}`);
                continue;
            }
            if (field.blinding === true) {
                reasons.push(`clause ${spec.clauseId} carries a value for its blinding field ${name}, which would be public and the same in every order`);
            } else if (fieldCarriesPrivate(field)) {
                reasons.push(`clause ${spec.clauseId} carries a value for its private field ${name}`);
            }
        }
    }
    if (reasons.length > 0) {
        throw new Error(`Nothing was published: ${document} is pinned in public, and ${reasons.join("; ")}.`);
    }
}

/** The blinding values of a clause's committed data that blind nothing: a
 *  zero value, and a value another clause of the same agreement carries (one
 *  guess would then confirm both). `seen` collects the values met so far in
 *  the agreement. A value that is not 32 bytes of hex is `validateContent`'s
 *  to report. */
function blindingValueIssues(
    clause: string,
    data: Record<string, unknown>,
    spec: ProjectionSpecView,
    seen: Map<string, string>,
): CommitmentAgreementIssue[] {
    const issues: CommitmentAgreementIssue[] = [];
    for (const field of spec.fields) {
        if (field.blinding !== true) continue;
        const value = ownValue(data, field.name);
        if (!isBytes32Hex(value)) continue;
        const key = value.toLowerCase();
        if (isZeroBlindingValue(key)) {
            issues.push({
                clause,
                path: field.name,
                message: "the blinding value is zero, which blinds nothing; draw a fresh 32-byte value (withFreshBlinding) before signing",
            });
            continue;
        }
        const other = seen.get(key);
        if (other !== undefined) {
            issues.push({
                clause,
                path: field.name,
                message: `the clause carries the same blinding value as clause ${other} of this agreement; draw a fresh value for each clause (withFreshBlinding) before signing`,
            });
            continue;
        }
        seen.set(key, clause);
    }
    return issues;
}

/**
 * The off-chain layer of the verification stack, run on BOTH sides of the bilateral commit
 * (buyer before initiating, seller before counter-signing) so neither party
 * signs an invalid agreement. Four checks: every present clause conforms to
 * its clause spec (validateSignedContent: a clause whose spec declares
 * `emptyAnchor` signs the empty anchor `{}` and nothing else, and every other
 * clause's content, `{}` included, is validated over its fields); where a denomination pin is composed, the pin equals the token of
 * the commitment about to be signed; the order carries every clause of the
 * design its provenance names (the registered agreement's and the
 * process-design-scoped ones) and every designer value (`block.design.fills`) the
 * design sets arrives unchanged — `design` is the hydrated process design the
 * agreement's provenance names, `null` when none was read, and an agreement
 * naming a design then fails (a buyer or a seller never drops a designed
 * clause or changes a designer's value); and the `checkoutHash` about to be
 * signed equals the merkle root recomputed from the clauses. The agreement's
 * topology leaf is well formed, and present wherever a design is named
 * (`topologyIssues`), it names no order when the commitment opens a process
 * (`processId` zero), and it names as many orders as the matching design
 * entry follows entries (`designIssues`); which orders it names needs the
 * chain, so it is the counter-signer's own check (`followedOrderIssues`),
 * never this gate's. Each clause's spec keeps the private set's rules
 * (`fieldSetRuleErrors`, re-checked on the view in hand), and names no
 * private field in a list another actor fills (`block.design.fills`,
 * `block.checkout.catalogueFills`, `profileFills`), whose values are pinned
 * in plain text (`namedPrivateFieldIssues`). A private clause's
 * blinding value blinds: no design the agreement names carries one, its spec
 * names the blinding field in no list another actor fills
 * (`block.design.fills`, `block.checkout.catalogueFills`, `profileFills`,
 * `catalogueMeasures`), the value is not zero, and no two clauses of the
 * agreement share one. A private committed set's entry is hashed as a field
 * tree seeded by its spec's blinding field, and a public set's entry as its
 * canonical bytes (`fieldTreeIssues`). Catches a
 * malformed agreement before a chain round-trip.
 *
 * `commitment` is the commitment being signed. It alone carries the payment
 * and the token: no clause restates either, so there is no copy across the
 * two to compare.
 */
export function validateCommitmentAgreement(
    agreement: Agreement,
    expectedHash: `0x${string}`,
    specs: SpecSource,
    commitment: Commitment,
    design: HydratedProcessDesign | null,
): { ok: boolean; issues: CommitmentAgreementIssue[] } {
    const issues = commitmentAgreementIssues(agreement, expectedHash, specs, commitment, design, "whole");
    return { ok: issues.length === 0, issues };
}

/**
 * What a candidate can check of an agreement in its PUBLIC form
 * (`publicForm`: each private clause withheld, its `dataHash` in place of its
 * content) before it answers a race draft or a quote request, which it does
 * unsigned. Every check of the sign gate (`validateCommitmentAgreement`) runs
 * on every clause that carries its content, and on the agreement as a whole:
 * the denomination pin where its clause is readable, the design, the
 * topology and the merkle root, which a withheld clause's fingerprint enters
 * as its leaf. A withheld clause is checked for what can be read of it: its
 * spec is loaded, it declares a private field (a public clause is never
 * withheld, so one that arrives withheld is refused), and the spec keeps the
 * private set's rules. Its content is not read, so this check never stands
 * in for the gate: no signature is made on it. The candidate that wins
 * receives the agreement whole and passes the gate before it counter-signs.
 */
export function validatePublicFormAgreement(
    agreement: Agreement,
    expectedHash: `0x${string}`,
    specs: SpecSource,
    commitment: Commitment,
    design: HydratedProcessDesign | null,
): { ok: boolean; issues: CommitmentAgreementIssue[] } {
    const issues = commitmentAgreementIssues(agreement, expectedHash, specs, commitment, design, "public");
    return { ok: issues.length === 0, issues };
}

/** The parts of a received agreement that are present and are not records. */
function unreadableParts(agreement: Agreement): CommitmentAgreementIssue[] {
    const issues: CommitmentAgreementIssue[] = [];
    if (agreement.provenance !== undefined && !isPlainRecord(agreement.provenance)) {
        issues.push({ clause: "", path: "provenance", message: `the agreement's provenance is not a record, so the design it names cannot be read` });
    }
    for (const clauseEntry of agreement.clauses) {
        if (clauseEntry.data !== undefined && !isPlainRecord(clauseEntry.data)) {
            issues.push({ clause: clauseEntry.clause, path: "data", message: `the clause's content is not a record, so no check can read it` });
        }
    }
    return issues;
}

/** The checks of `validateCommitmentAgreement` (`form` "whole": a withheld
 *  clause is refused) and of `validatePublicFormAgreement` (`form` "public":
 *  a withheld clause is checked for what can be read of it). Every other
 *  check is the same in both. */
function commitmentAgreementIssues(
    agreement: Agreement,
    expectedHash: `0x${string}`,
    specs: SpecSource,
    commitment: Commitment,
    design: HydratedProcessDesign | null,
    form: "whole" | "public",
): CommitmentAgreementIssue[] {
    // A received agreement is JSON another party wrote: content or a
    // provenance that is present and is no record (`null`, a list, a number)
    // is reported here, before any check reads into it.
    const unreadable = unreadableParts(agreement);
    if (unreadable.length > 0) return unreadable;
    const issues: CommitmentAgreementIssue[] = [];
    // Each blinding value met so far in this agreement, lowercased → its clause.
    const blindingSeen = new Map<string, string>();

    for (const clauseEntry of agreement.clauses) {
        // Structural, before any spec lookup (an attacker can withhold the spec
        // by naming an unregistered clause id): a clause carries EITHER
        // plaintext `data` OR a content-withheld `dataHash`, never both. The
        // signed merkle leaf uses `dataHash` verbatim while the review renders
        // `data`, so a clause carrying both signs one thing and shows another.
        if (clauseEntry.data !== undefined && clauseEntry.dataHash !== undefined) {
            issues.push({
                clause: clauseEntry.clause,
                path: "dataHash",
                message: `clauseEntry carries both plaintext data and a dataHash fingerprint — exactly one is allowed (the signed leaf uses dataHash while the review shows data)`,
            });
            continue;
        }
        // The sign gate refuses what it cannot read (the maintainer's ruling):
        // a content-withheld clause is a leaf the signer binds unread — the
        // public form withholds AFTER the signatures (`publicForm`, at the
        // pin), never before — and a clause whose spec is not in the
        // signer's SpecSource is a term no check can run on. Neither is
        // skipped: "not loaded" never reads as "nothing to check". A display
        // surface keeps resolved-empty as absence; a signature does not.
        if (clauseEntry.data === undefined && form === "whole") {
            issues.push({
                clause: clauseEntry.clause,
                path: "dataHash",
                message: "the clause's content is withheld — a signer binds no leaf it cannot read; sign the agreement with every clause's content, and withhold at the pin",
            });
            continue;
        }
        const spec = specs.get(clauseEntry.clause);
        if (!spec) {
            issues.push({
                clause: clauseEntry.clause,
                path: "clause",
                message: "the clause's spec is not loaded, so its terms cannot be checked — resolve the key through the list of keys under the clause kind before signing; a key no registry holds is not signed",
            });
            continue;
        }
        issues.push(...setRuleIssues(clauseEntry.clause, spec));
        issues.push(...namedPrivateFieldIssues(clauseEntry.clause, spec));
        if (clauseEntry.data === undefined) {
            // The public form withholds a clause that declares a private
            // field, and keeps every other one: a public clause arriving
            // withheld hides content the candidate is owed in plain text.
            if (!specHasPrivateField(spec)) {
                issues.push({
                    clause: clauseEntry.clause,
                    path: "dataHash",
                    message: "the clause declares no private field, yet its content is withheld — a public clause travels in plain text",
                });
            }
            continue;
        }
        issues.push(...fieldTreeIssues(clauseEntry, spec));
        // The signed content: `{}` and nothing else for a clause whose spec
        // declares `emptyAnchor` (its content is attested later), and content
        // valid over `fields` for every other clause, `{}` included
        // (`validateSignedContent`). The rule reads the spec's top level,
        // never its article: `block` is presentation.
        const result = validateSignedContent(clauseEntry.data, spec);
        if (!result.ok) {
            for (const e of result.errors) {
                issues.push({ clause: clauseEntry.clause, path: e.path, message: e.message });
            }
        }
        // The empty anchor carries no blinding value to check.
        if (spec.emptyAnchor === true) continue;
        issues.push(...blindingValueIssues(clauseEntry.clause, clauseEntry.data, spec, blindingSeen));
    }

    // The denomination pin (when composed) == the commitment's token. A
    // missing or malformed pin is already reported above (the field is
    // required by its spec), so only a pin that IS present is compared.
    const pinned = denominationPin(agreement, specs);
    const pin = pinned ? addressLeaf(pinned.clauseEntry, pinned.field) : undefined;
    if (pinned && pin && !hexEqual(pin, commitment.token)) {
        issues.push({
            clause: pinned.clauseEntry.clause,
            path: pinned.field,
            message: `this process design is denominated by design (${pin}); the commitment token ${commitment.token} contradicts the pinned term`,
        });
    }

    issues.push(...designIssues(agreement, specs, design));
    if (design != null) issues.push(...designBlindingIssues(agreement, specs, design));
    issues.push(...topologyIssues(agreement, commitment));

    if (issues.length === 0) {
        let computed: `0x${string}` | null = null;
        try {
            computed = computeCheckoutHash(agreement);
        } catch (cause) {
            issues.push({
                clause: "(merkle)",
                path: "checkoutHash",
                message: `agreement content failed to encode: ${errorMessage(cause)}`,
            });
        }
        if (computed && !hexEqual(computed, expectedHash)) {
            issues.push({
                clause: "(merkle)",
                path: "checkoutHash",
                message: `signed hash ${expectedHash} does not match the agreement's computed root ${computed}`,
            });
        }
    }

    return issues;
}

/** The refusal a thrower of these checks raises: each issue, the clause
 *  named by its spec's id where the spec is loaded. */
function agreementRefusal(label: string, verb: string, issues: readonly CommitmentAgreementIssue[], specs: SpecSource): Error {
    return new Error(
        `${label} isn't valid to ${verb} yet: ${issues
            .map((i) => `${clauseIdOrKey(i.clause, specs)} ${i.path}: ${i.message}`)
            .join("; ")}`,
    );
}

/**
 * The ONE off-chain validation thrower every signature routes through — buyer sign, seller
 * counter-sign, and the checkout's early pre-wallet check all call this, so no
 * path signs an agreement whose clauses violate their clause specs, whose
 * denomination pin differs from the commitment's token, whose designer values
 * differ from the design it names, or whose hash doesn't match its recomputed
 * merkle root.
 *
 * `commitment` is the commitment being signed. `design` is the hydrated
 * process design the agreement's provenance names, or `null` when the caller read
 * none — which refuses any agreement naming a design.
 */
export function assertAgreementSignable(
    agreement: Agreement,
    expectedHash: `0x${string}`,
    specs: SpecSource,
    commitment: Commitment,
    design: HydratedProcessDesign | null,
    label = "This order",
): void {
    const check = validateCommitmentAgreement(agreement, expectedHash, specs, commitment, design);
    if (!check.ok) throw agreementRefusal(label, "sign", check.issues, specs);
}

/** The thrower of `validatePublicFormAgreement`: a candidate's check of a
 *  draft in its public form before it answers, unsigned. */
export function assertPublicFormAnswerable(
    agreement: Agreement,
    expectedHash: `0x${string}`,
    specs: SpecSource,
    commitment: Commitment,
    design: HydratedProcessDesign | null,
    label = "This draft",
): void {
    const check = validatePublicFormAgreement(agreement, expectedHash, specs, commitment, design);
    if (!check.ok) throw agreementRefusal(label, "answer", check.issues, specs);
}

// ── Process design building (design-time projection) ─────────────────────────────

/** The DAG slice of a design-time order the process design build reads:
 *  its (synthetic) hash and its parent edges. */
export interface ProcessOrderNode {
    orderHash: string;
    follows?: readonly string[];
}

/** An agreement is a composition of at least one clause: an empty one's
 *  root is bytes32(0), which the list of keys' `register` refuses
 *  (`ZeroKey`). Throws, naming `label`. No clause of any shape is
 *  required: the commitment carries the payment and the token, and the
 *  agreement format carries the topology (`Agreement.follows`). */
function assertComposesAClause(clauses: Readonly<Record<Hex, Record<string, unknown>>>, label: string): void {
    if (Object.keys(clauses).length === 0) {
        throw new Error(`${label}: composes no clause — its key would be bytes32(0), which the list of keys (agreement kind) refuses`);
    }
}

/** The values a process design keeps for one clause: those of the fields
 *  its `design.fills` names, less every blinding field and every private
 *  field. The test is per field, so a value of a field the list does not
 *  name is dropped, whatever arrived with it (a process design pasted
 *  whole, or another builder's tool). A process design and its agreements
 *  are pinned in public, so a field whose spec marks it `private`
 *  (`fieldCarriesPrivate`) keeps no value here, whatever the list names; a
 *  field with no disposition is public. A clause whose spec is not loaded
 *  keeps nothing. */
function designFillValues(
    spec: ProjectionSpecView | undefined,
    values: Record<string, unknown>,
): Record<string, unknown> {
    const fills = spec ? specDesignFills(spec) : [];
    if (fills.length === 0) return {};
    // A blinding value is never a design's: it is public there and the same
    // in every order, so it is dropped even where a spec names it a fill.
    const withheld = new Set(
        spec!.fields.filter((f) => f.blinding === true || fieldCarriesPrivate(f)).map((f) => f.name),
    );
    return Object.fromEntries(Object.entries(values).filter(([field]) => fills.includes(field) && !withheld.has(field)));
}

/** A clause's label for a build error: the spec's own `clauseId` beside its
 *  key when the spec is loaded, the key alone otherwise. */
function clauseLabel(clauseKey: string, spec: ProjectionSpecView | undefined): string {
    return spec ? `${spec.clauseId} (${clauseKey})` : clauseKey;
}

/** The spec of a clause composed at `level`; throws when it is not loaded or
 *  declares a scope this reader does not know. */
function composedSpec(specs: SpecSource, clauseKey: Hex, level: string): ProjectionSpecView {
    const spec = specs.get(clauseKey);
    if (!spec) throw new Error(`clause ${clauseKey} is composed ${level} but its spec is not loaded`);
    assertKnownScope(clauseKey, spec);
    return spec;
}

/** Refuses a clause composed on an order that does not belong there: its spec
 *  not loaded, a scope this reader does not know, or process-design scope. */
function assertOrderScoped(specs: SpecSource, clauseKey: Hex): void {
    const spec = composedSpec(specs, clauseKey, "on an order");
    if (specIsProcessDesignScoped(spec)) {
        throw new Error(
            `${clauseLabel(clauseKey, spec)} declares design.scope "process-design" — compose it once for the whole process design, not on an order`,
        );
    }
}

/** The clauses that bind a whole process design, as its document carries them:
 *  each one's spec declares `design.scope: "process-design"`, and only its
 *  `design.fills` values are kept, the value-free rule agreements follow. The
 *  one rule for a drawn design and a written one. */
function composeProcessDesignClauses(
    processDesignClauses: Readonly<Record<Hex, Record<string, unknown>>>,
    specs: SpecSource,
): Record<Hex, Record<string, unknown>> {
    const out: Record<Hex, Record<string, unknown>> = {};
    for (const [clauseKey, values] of Object.entries(processDesignClauses) as [Hex, Record<string, unknown>][]) {
        const spec = composedSpec(specs, clauseKey, "for the whole process design");
        if (!specIsProcessDesignScoped(spec)) {
            throw new Error(
                `${clauseLabel(clauseKey, spec)} does not declare design.scope "process-design" — compose it on an order, not for the whole process design`,
            );
        }
        out[clauseKey] = designFillValues(spec, values);
    }
    return out;
}

/** What a design-time build produces: the process design (one agreement per
 *  canvas order, each binding a registered agreement by key) and the
 *  agreements newly composed for it, keyed by `agreementHashOf` — the ones to
 *  pin and register on the list of keys under the agreement kind (one stake each; a key already
 *  registered is skipped) before the process design is registered. */
export interface BuiltProcessDesign {
    processDesign: ProcessDesign;
    agreements: Record<Hex, RegisteredAgreement>;
}

/** Compose ONE agreement's registered agreement from the clauses a designer
 *  selected: the scope check (a process-design-scoped clause never composes on an
 *  order; a composed key's spec must be loaded), the value-free rule (only
 *  `block.design.fills` values survive), and the floor (at least one clause,
 *  `assertComposesAClause`).
 *  The result is the registered agreement's
 *  document and its key — what the list of keys (agreement kind) takes, whether the
 *  designer registers it on its own or a process design's publish registers it
 *  for an agreement. `buildProcessDesign` composes every new agreement through
 *  this one function.
 *
 *  The agreement carries exactly the clauses the designer selected: nothing
 *  is written in. No topology is composed: who follows whom is the process design
 *  entry's `follows`. */
export function composeOrderAgreement(args: {
    /** clauseKey → the designer's composed values for this order. */
    clauses: Readonly<Record<Hex, Record<string, unknown>>>;
    specs: SpecSource;
}): { composed: RegisteredAgreement; agreementHash: Hex } {
    const { clauses: composedClauses, specs } = args;
    for (const clauseKey of Object.keys(composedClauses) as Hex[]) assertOrderScoped(specs, clauseKey);
    // Design time is STRUCTURAL: the agreement keeps the designer's clause
    // SELECTION, but a clause's field values are transaction particulars —
    // filled at checkout, never composed. Only clauses declaring designer
    // fills (block.design.fills — the designer's tailoring, consent's
    // affixed documents) keep their composed values; everything else
    // strips to `{}` here, so agreements are value-free by construction.
    const clauses: Record<Hex, Record<string, unknown>> = {};
    for (const [clauseKey, values] of Object.entries(composedClauses) as [Hex, Record<string, unknown>][]) {
        clauses[clauseKey] = designFillValues(specs.get(clauseKey), values);
    }
    assertComposesAClause(clauses, "the agreement");
    const composed: RegisteredAgreement = { clauses };
    return { composed, agreementHash: agreementHashOf(composed) };
}

/** A designer's own words on a document, and the editorial fields of a process
 *  design, in the order they are written. */
const EDITORIAL_WORDS = ["name", "summary", "description"] as const;
const EDITORIAL_FIELDS = [...EDITORIAL_WORDS, "imageURI", "imageAlt"] as const;

/** Whether a party gave a value. In the checkout plan and in an authored
 *  document a null means "not given", the same as a missing value: it is
 *  never written, and it never stands in for a value. */
export function isGiven<T>(value: T): value is NonNullable<T> {
    return value !== undefined && value !== null;
}

/** Those of `fields` that `doc` holds: by default each one that is given (`isGiven`). */
function heldText<K extends string>(
    doc: { readonly [F in K]?: string },
    fields: readonly K[],
    held: (text: string | undefined) => boolean = isGiven,
): { [F in K]?: string } {
    return Object.fromEntries(fields.filter((f) => held(doc[f])).map((f) => [f, doc[f]])) as { [F in K]?: string };
}

/** Build the process design from the design's orders. Each canvas order
 *  becomes one agreement binding a registered agreement: EITHER a
 *  registered agreement bound as is (`registeredByOrderId`), OR the clauses
 *  the designer composed for it (`clausesByOrderId`), which become a new
 *  agreement — value-free, carrying exactly the clauses composed for it
 *  (composition time is the only place; checkout adds no clause). Each entry carries its own topology as `follows`, the local
 *  labels of the entries whose orders it follows (`[]` on the root); a
 *  registered agreement names none. */
export function buildProcessDesign(args: {
    name?: string;
    summary?: string;
    description?: string;
    /** The designer's image and its alternative text — editorial, outside the hash. */
    imageURI?: string;
    imageAlt?: string;
    orders: readonly ProcessOrderNode[];
    /** orderId → clauseKey → the designer's composed values. */
    clausesByOrderId: Readonly<Record<string, Readonly<Record<Hex, Record<string, unknown>>>>>;
    /** orderId → the registered agreement (hydrated and verified against
     *  its key) the agreement binds as is. An order named here composes no
     *  clauses of its own. */
    registeredByOrderId?: Readonly<Record<string, RegisteredAgreement>>;
    /** The clauses that bind the whole process design — clauses declaring
     *  `block.design.scope: "process-design"`, composed ONCE for the whole design
     *  (clauseKey → the designer's values). Optional; absent = none. */
    processDesignClauses?: Readonly<Record<Hex, Record<string, unknown>>>;
    specs: SpecSource;
}): BuiltProcessDesign {
    const { orders, clausesByOrderId, registeredByOrderId, processDesignClauses, specs } = args;
    // SCOPE VERIFICATION: a clause binds where its spec
    // declares — a process-design-scoped clause composed on an order (or an
    // agreement-scoped clause composed at process design level) is a build error,
    // never a silent no-op. Both directions refused, no clause composed here
    // stands at both levels; a registered agreement bound as is was composed
    // elsewhere, and `assertClauseKeysAtOneLevel` below refuses a key it
    // shares with the process design clauses. A composed key whose spec is not
    // loaded is a build error too: the build never composes a clause it
    // cannot read.
    for (const clauseMap of Object.values(clausesByOrderId)) {
        for (const clauseKey of Object.keys(clauseMap) as Hex[]) assertOrderScoped(specs, clauseKey);
    }
    const processDesignSelection = composeProcessDesignClauses(processDesignClauses ?? {}, specs);
    // Re-label each design-time (synthetic) order id to a clean local label
    // naming the future agreement. The process design carries no chain ids and no
    // party addresses.
    const idToLocal = new Map(orders.map((o, i) => [o.orderHash, agreementLabel(i)]));
    const agreements: Record<Hex, RegisteredAgreement> = {};
    const boundAsIs: Record<Hex, RegisteredAgreement> = {};
    const entries: ProcessDesignAgreement[] = orders.map((order, i) => {
        const id = agreementLabel(i);
        const parents = (order.follows ?? []).map((p) => idToLocal.get(p) ?? p);
        const bound = registeredByOrderId?.[order.orderHash];
        if (bound) {
            if (Object.keys(clausesByOrderId[order.orderHash] ?? {}).length > 0) {
                throw new Error(`${id} binds a registered agreement and also composes clauses — choose one`);
            }
            return bindRegisteredAgreement(id, bound, parents, boundAsIs);
        }
        // The one composition rule (`composeOrderAgreement`): the designer's
        // clause SELECTION, value-free but for design fills.
        const { composed: registeredAgreement, agreementHash } = composeOrderAgreement({
            clauses: clausesByOrderId[order.orderHash] ?? {},
            specs,
        });
        agreements[agreementHash] = registeredAgreement;
        return { id, agreementHash, clauses: {}, follows: parents };
    });
    const processDesign: ProcessDesign = {
        // Editorial fields left empty are left out, not published as "".
        ...heldText(args, EDITORIAL_FIELDS, (text) => Boolean(text)),
        ...(Object.keys(processDesignSelection).length > 0 ? { processDesignClauses: processDesignSelection } : {}),
        agreements: entries,
    };
    assertClauseKeysAtOneLevel({ processDesign, agreements: { ...boundAsIs, ...agreements } });
    return { processDesign, agreements };
}

/** The local label of a design's entry at place `i`, which `follows` names. */
function agreementLabel(i: number): string {
    return `agreement-${i}`;
}

/** The document pinned for an agreement that a design's publish registers: the
 *  agreement with its own words, and, where it has no name, one that says which
 *  order of the design it was composed for: `<design> · order 1` for the first
 *  entry. An agreement two entries bind is named after the first. The key the
 *  agreement is registered under is over its clauses, so no name changes it. */
export function pinnedAgreement(processDesign: ProcessDesign, agreementHash: Hex, agreement: RegisteredAgreement): RegisteredAgreement {
    if (agreement.name || !processDesign.name) return agreement;
    const place = processDesign.agreements.findIndex((entry) => hexEqual(entry.agreementHash, agreementHash));
    return { ...agreement, name: `${processDesign.name} · order ${place + 1}` };
}

/** The entry that binds a registered agreement as it is, which is recorded in
 *  `into` under its hash. Throws when the hash is a reserved key. */
function bindRegisteredAgreement(
    id: string, bound: RegisteredAgreement, follows: string[], into: Record<Hex, RegisteredAgreement>,
): ProcessDesignAgreement {
    const agreementHash = agreementHashOf(bound);
    assertNotReservedKey(agreementHash, `${id} agreementHash`);
    into[agreementHash] = { clauses: bound.clauses };
    return { id, agreementHash, clauses: {}, follows };
}

/**
 * An authored agreement (`agreements/<name>.json`): the clauses a
 * designer composes into it, written by clause NAME with the
 * designer's fills, beside the designer's own words. Seed time only.
 */
export interface AuthoredAgreement {
    name?: string;
    summary?: string;
    description?: string;
    clauses: Record<string, Record<string, unknown>>;
}

/**
 * Compose an AUTHORED agreement (`agreements/*.json`, clause names) into the
 * registered agreement it names: the names resolved to keys
 * (`resolveAuthoredClauseKeys`), then the one composition rule
 * (`composeOrderAgreement`: the scope check, the value-free rule, at least
 * one clause). Returns the document the
 * seeding pins — the designer's words beside the composed clauses — and its
 * key. Seed time only.
 */
export function composeAuthoredAgreement(
    authored: object,
    specs: SpecSource,
): { document: RegisteredAgreement; agreementHash: Hex } {
    const doc = resolveAuthoredClauseKeys(authored, specs) as Partial<AuthoredAgreement> & {
        clauses?: Record<Hex, Record<string, unknown>>;
    };
    if (!isPlainRecord(doc.clauses)) {
        throw new Error("the authored agreement has no clauses");
    }
    for (const [clauseKey, fills] of Object.entries(doc.clauses)) {
        if (!isPlainRecord(fills)) {
            throw new Error(`clause ${clauseKey}: the designer's fills are not an object — write {} for a clause only selected`);
        }
    }
    const { composed, agreementHash } = composeOrderAgreement({ clauses: doc.clauses, specs });
    const document: RegisteredAgreement = {
        ...heldText(doc, EDITORIAL_WORDS),
        clauses: composed.clauses,
    };
    return { document, agreementHash };
}

/**
 * Compose a SET of authored agreements, by name (`agreements/*.json`, each
 * file's basename), each through `composeAuthoredAgreement`. Returns each
 * one's document and key, by name. Seed time only.
 */
export function composeAuthoredAgreements(
    authoredByName: Readonly<Record<string, object>>,
    specs: SpecSource,
): Record<string, { document: RegisteredAgreement; agreementHash: Hex }> {
    return Object.fromEntries(Object.entries(authoredByName).map(([name, doc]) => [name, composeAuthoredAgreement(doc, specs)]));
}

/**
 * Build an AUTHORED process design (`process-designs/*.json`) over authored agreements:
 * each agreement names the agreement it binds (`agreements[].agreement`,
 * the authored agreement's name) and carries its own topology as
 * `follows` (`agreement-<j>` labels); `processDesignClauses` are written by
 * clause name. The entry binds the named agreement's hash — the same key
 * whether a designer registers that agreement on its own or this seeding
 * registers it — and carries the written `follows` (`[]` when absent). Returns the process design and each DISTINCT agreement once, keyed.
 * Seed time only.
 */
export function composeAuthoredProcessDesign(
    authored: object,
    agreementsByName: Readonly<Record<string, RegisteredAgreement>>,
    specs: SpecSource,
): BuiltProcessDesign {
    const doc = resolveAuthoredClauseKeys(authored, specs) as {
        name?: string;
        summary?: string;
        description?: string;
        imageURI?: string;
        imageAlt?: string;
        faq?: ProcessDesign["faq"];
        processDesignClauses?: Record<Hex, Record<string, unknown>>;
        agreements?: { id?: string; agreement?: string; follows?: string[]; clauses?: unknown }[];
    };
    if (!Array.isArray(doc.agreements) || doc.agreements.length === 0) {
        throw new Error("the authored process design has no agreements");
    }
    const agreements: Record<Hex, RegisteredAgreement> = {};
    const entries: ProcessDesignAgreement[] = doc.agreements.map((entry, i) => {
        const id = entry.id ?? agreementLabel(i);
        if (typeof entry.agreement !== "string" || entry.agreement.length === 0) {
            throw new Error(`${id} names no agreement — write the authored agreement's name as "agreement"`);
        }
        if (entry.clauses !== undefined) {
            throw new Error(`${id} writes clauses inline — compose them as an authored agreement and name it`);
        }
        const bound = agreementsByName[entry.agreement];
        if (!bound) throw new Error(`${id} names agreement "${entry.agreement}", which is not among the authored agreements`);
        return bindRegisteredAgreement(id, bound, Array.isArray(entry.follows) ? [...entry.follows] : [], agreements);
    });
    const processDesign: ProcessDesign = {
        ...heldText(doc, EDITORIAL_FIELDS),
        ...(isGiven(doc.faq) ? { faq: doc.faq } : {}),
        ...(isGiven(doc.processDesignClauses) ? { processDesignClauses: composeProcessDesignClauses(doc.processDesignClauses, specs) } : {}),
        agreements: entries,
    };
    assertClauseKeysAtOneLevel({ processDesign, agreements });
    return { processDesign, agreements };
}

/** Whether a deployment's value names a contract: an address that is not zero. */
function isNonZeroAddress(value: unknown): value is Address {
    return isAddressHex(value) && value !== zeroAddress;
}

/**
 * Fill the deployment's denomination into a built process design. A reference
 * process design is written once and anchored on every chain, but the token it is
 * denominated in exists only on a deployed chain (the devnet's deployment,
 * Sepolia's ruled token), so the written file leaves the pin unfilled and the
 * seeding fills it before anchoring: the anchored `processDesignHash` is over the
 * filled process design, never the written one. Unfilled, the pin is what the format
 * reads it as, a required field missing, so the written file signs nothing as
 * it stands. Read by the spec's shape, never by a clause or field name: every
 * clause whose spec declares a denomination pin (`specDenominationPinField`:
 * process-design-scoped, of the denomination article, with exactly one
 * designer-filled `address-hex` field) has that field, when the file left it
 * unfilled, set to `tokenAddress`. A field already filled is never overwritten;
 * a process design with no such field is returned as it was. Seed time only.
 */
export function fillDeployTimeToken<T extends { processDesignClauses?: Record<string, Record<string, unknown>> }>(
    processDesign: T,
    tokenAddress: Address,
    specs: SpecSource,
): T {
    if (!isNonZeroAddress(tokenAddress)) {
        throw new Error(`the deployment's token is not an address: ${String(tokenAddress)}`);
    }
    const entries = processDesign.processDesignClauses ?? {};
    let filledAny = false;
    const filled = Object.fromEntries(Object.entries(entries).map(([clauseKey, values]) => {
        const spec = specs.get(clauseKey as Hex);
        const field = spec ? specDenominationPinField(spec) : undefined;
        if (!field) return [clauseKey, values];
        const current = ownValue(values, field);
        if (current !== undefined && current !== null && current !== "") return [clauseKey, values];
        filledAny = true;
        return [clauseKey, { ...(values ?? {}), [field]: tokenAddress }];
    }));
    return filledAny ? { ...processDesign, processDesignClauses: filled } : processDesign;
}

/**
 * The token a WRITTEN reference process design's unfilled denomination pin is filled
 * with at seeding (`fillDeployTimeToken`). A written file may name, beside
 * the pin, the deployment's own address the designer pins:
 * `"deployTimeToken": { "deployment": "<key>" }` pins the address the
 * deployment holds under that key, read from `deployment`, the deployment's
 * addresses keyed as `deployments/<chainId>.json` keys them. A file that names
 * none takes `deploymentToken`, the deployment's token for every other pinned
 * reference. Read from the written file, never the built process design:
 * `composeAuthoredProcessDesign` drops the key, so the name enters no hash;
 * only the address it resolves to does, through the pin. Throws when the named
 * address is not an address of the deployment, or when the file names none
 * and no deployment token was given. Seed time only.
 */
export function deployTimeTokenOf(
    written: object,
    deployment: Readonly<Record<string, unknown>>,
    deploymentToken: Address | undefined,
): Address {
    const named = (written as { deployTimeToken?: { deployment?: unknown } }).deployTimeToken;
    if (named !== undefined) {
        const entry = named?.deployment;
        if (typeof entry !== "string" || entry.length === 0) {
            throw new Error(`deployTimeToken names no address of the deployment: ${JSON.stringify(named)}`);
        }
        const address = deployment[entry];
        if (!isNonZeroAddress(address)) {
            throw new Error(`the deployment's "${entry}", which deployTimeToken names, is not an address: ${String(address)}`);
        }
        return address;
    }
    if (deploymentToken === undefined || deploymentToken === null || deploymentToken === ("" as Address)) {
        throw new Error("not decided — no deployment token is named, and the file names no address of the deployment for its pin");
    }
    return deploymentToken;
}

export function serializeProcessDesign(processDesign: ProcessDesign): {
    json: string;
    processDesignHash: `0x${string}`;
} {
    // The pinned document carries everything — INCLUDING the editorial
    // name/summary/description. But the process design hash (→ slug + on-chain
    // anchor) derives from the COMPOSITION ONLY, so editorial edits never
    // fork identity: identical compositions collapse to one binding regardless
    // of their prose.
    const json = canonicalize(processDesign);
    const processDesignHash = processDesignHashOf(processDesign);
    return { json, processDesignHash };
}

/** For each clause entry whose spec carries a mark (`markOf`), the array the
 *  mark's field (`fieldOf`) holds in the entry's data, with the mark. A clause
 *  whose spec is not loaded, carries no mark, or whose marked value is not an
 *  array contributes nothing. */
export function markedArrays<M>(
    clauseEntries: readonly { clause: Hex; data?: Record<string, unknown> }[],
    specs: SpecSource,
    markOf: (spec: ProjectionSpecView) => M | undefined,
    fieldOf: (mark: M) => string,
): { clause: Hex; mark: M; values: unknown[] }[] {
    return clauseEntries.flatMap(({ clause, data }) => {
        const spec = specs.get(clause);
        const mark = spec ? markOf(spec) : undefined;
        const values = mark ? ownValue(data, fieldOf(mark)) : undefined;
        if (!mark || !Array.isArray(values)) return [];
        return [{ clause, mark, values }];
    });
}

/** Whether `raw` is a way to combine a catalog measure that this version
 *  knows (`CatalogueMeasure.combine`). */
export function isKnownCombine(raw: unknown): raw is CatalogueMeasure["combine"] {
    return raw === "sum" || raw === "single-unit";
}
