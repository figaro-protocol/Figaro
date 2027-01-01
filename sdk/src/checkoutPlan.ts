/**
 * checkoutPlan.ts — the buyer-side checkout planning vocabulary: the
 * fill-where-composed clause writers, the sub-order seller plan (the
 * per-clause binding cursor), live contributor pricing, and the open
 * rate-quantity-source registry.
 *
 * Everything here shapes COMMITTED bytes (the agreement clauses the merkle
 * root hashes) or the payment figures the commitments sign, so a second
 * frontend must reproduce it exactly. No clause and no field is ever named:
 * clauses are found by what their specs declare in `block.checkout`
 * (`pricedLines`, `derives`, `catalogueFills`, `profileFills`,
 * `catalogueMeasures`) and `block.design` (the denomination pin), through the
 * caller's `SpecSource` — ANY registered clause declaring them participates,
 * including clauses this code has never seen. A fill whose clause isn't
 * composed is a no-op, so the same call serves the root and every sub-order.
 */

import { parseUnits } from "viem";
import { geohashCentroidDistanceKm } from "./derive/geo.js";
import { GEOHASH_FORMAT } from "./clauses/index.js";
import { ownValue } from "./clauses/fieldValue.js";
import {
    specCatalogFills,
    specCatalogueMeasures,
    specCheckoutDerivations,
    specDenominationPinField,
    specDesignFills,
    isGiven,
    markedArrays,
    specEndpoints,
    specMarkedFields,
    specPricedLines,
    specProfileFills,
    withSpecDefaults,
    type CatalogueMeasure,
    type PricedLinesMark,
    type ProjectionSpecView,
    type SpecSource,
} from "./projection.js";
import { agreementClauses, rootAgreementOf, type HydratedProcessDesign, type ProcessDesignAgreement } from "./process.js";
import { planProcessOrders, type PlannedProcessOrder } from "./reconstructOrders.js";
import { hexEqual, isPlainRecord, isAddressHex, isDecimalAmountString, isDecimalIntegerString, type Hex } from "./types.js";
import type { CoSellerBinding } from "./memberProfile.js";
import type { CatalogItemMetadata } from "./memberCatalog.js";

/** An order's clause fields — the same map the agreement commits. */
type ClauseFields = Record<string, Record<string, unknown>>;

export interface ProcessDesignCheckoutLineItem {
    itemId: string;
    name: string;
    quantity: number;
    /** Decimal string, smallest unit (a priced-lines mark's `unitPrice` is a
     *  `bigint` field). */
    unitPrice: string;
    /** The catalog item this line sells, as the seller lists it. A composed
     *  clause's declared catalog measures (`block.checkout.catalogueMeasures`)
     *  read their `from` fields here (`fillCatalogueMeasures`). Absent for a
     *  line with no catalog item behind it: every measure is then missing. */
    catalogItem?: Readonly<Partial<CatalogItemMetadata>>;
    /** Catalog-sourced clause values (freight class / hazmat / cold-chain, …)
     *  folded onto their leaves. Keyed by clause key → field values. */
    clauseValues?: Record<string, Record<string, unknown>>;
}

/** The first composed clause whose LOADED spec satisfies `predicate` — each
 *  composed key reads its own spec (`specs.get(clauseKey)`). Undefined while
 *  the spec is unloaded — the fill degrades to a no-op, exactly as the
 *  registry-reading frontend does before its cache warms. The ONE lookup
 *  every spec-routed fill of this module runs. */
function composedClauseWhere(
    clauses: ClauseFields,
    specs: SpecSource,
    predicate: (spec: ProjectionSpecView) => boolean,
): Hex | undefined {
    return (Object.keys(clauses) as Hex[]).find((clauseKey) => {
        const spec = specs.get(clauseKey);
        return spec ? predicate(spec) : false;
    });
}

/** The first composed clause whose spec marks its priced lines
 *  (`specPricedLines`), with the mark. */
function composedPricedLines(
    clauses: ClauseFields,
    specs: SpecSource,
): { clauseKey: Hex; mark: PricedLinesMark } | undefined {
    const clauseKey = composedClauseWhere(clauses, specs, (spec) => specPricedLines(spec) !== undefined);
    const mark = clauseKey ? specPricedLines(specs.get(clauseKey)!) : undefined;
    return clauseKey && mark ? { clauseKey, mark } : undefined;
}

/**
 * The RFQ's priced fields inside the clauses, DERIVED from an agreement by
 * the spec's mark — the unit price of each committed line of every carried
 * clause whose spec marks its priced lines (`block.checkout.pricedLines`,
 * read through `specPricedLines`). The quoted figure itself is the
 * commitment's payment, which the quote always moves; these are only the
 * copies of it a clause carries. Empty when no carried clause marks priced
 * lines or the spec cache is cold, and an empty list still quotes (the
 * commitment's payment alone moves).
 */
export function derivePricedFields(
    clauseEntries: readonly { clause: Hex; data?: Record<string, unknown> }[],
    specs: SpecSource,
): { clause: Hex; path: string }[] {
    // Commercial terms are PUBLIC (never a content-withheld clause), so a
    // clause carrying only a fingerprint contributes no priced field.
    return markedArrays(clauseEntries, specs, specPricedLines, (mark) => mark.field).flatMap(({ clause, mark, values }) =>
        values.map((_, i) => ({ clause, path: `${mark.field}.${i}.${mark.unitPrice}` })));
}

/**
 * Write the order's lines into the first composed clause whose spec marks
 * its priced lines (`block.checkout.pricedLines`), each line written in the
 * item shape the spec declares: the mark's `quantity` and `unitPrice`
 * fields, and its `item` and `name` fields when the mark names them — no
 * other key. Writes nothing when no composed clause marks priced lines, or
 * when no lines are given. The payment and the token are the commitment's
 * own fields and never enter a clause, and nothing holds the lines' sum
 * equal to the payment (`pricedLinesSum` reads it for a review).
 */
export function fillPricedLines(
    clauses: ClauseFields,
    specs: SpecSource,
    lineItems?: ProcessDesignCheckoutLineItem[],
): ClauseFields {
    const target = composedPricedLines(clauses, specs);
    if (!target || !lineItems) return clauses;
    const { clauseKey, mark } = target;
    return {
        ...clauses,
        [clauseKey]: {
            ...clauses[clauseKey],
            [mark.field]: lineItems.map(({ itemId, name, quantity, unitPrice }) => ({
                ...(mark.item !== undefined && { [mark.item]: itemId }),
                ...(mark.name !== undefined && { [mark.name]: name }),
                [mark.quantity]: quantity,
                [mark.unitPrice]: unitPrice,
            })),
        },
    };
}

/** One committed priced line, read through its clause's mark. A role the
 *  mark does not name, or a value of the wrong shape, is undefined. */
export interface PricedLine {
    itemId?: string;
    name?: string;
    quantity?: bigint;
    unitPrice?: bigint;
}

/** An integer value as a bigint: a safe integer number, or a decimal string. */
function integerOf(value: unknown): bigint | undefined {
    if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
    if (isDecimalIntegerString(value)) return BigInt(value);
    return undefined;
}

/**
 * The priced lines an agreement commits, read from every clause whose spec
 * marks them (`block.checkout.pricedLines`), never by a field name: one entry
 * per such clause carrying content, its lines in committed order. A clause
 * whose spec is not loaded, or whose content is withheld, yields none.
 */
export function readPricedLines(
    clauseEntries: readonly { clause: Hex; data?: Record<string, unknown> }[],
    specs: SpecSource,
): { clause: Hex; lines: PricedLine[] }[] {
    return markedArrays(clauseEntries, specs, specPricedLines, (mark) => mark.field).map(({ clause, mark, values }) => ({
        clause,
        lines: values.map((entry): PricedLine => {
            const line = isPlainRecord(entry) ? entry : {};
            const text = (role: string | undefined) => role !== undefined && typeof line[role] === "string" ? line[role] as string : undefined;
            return {
                itemId: text(mark.item),
                name: text(mark.name),
                quantity: integerOf(line[mark.quantity]),
                unitPrice: integerOf(line[mark.unitPrice]),
            };
        }),
    }));
}

/** The sum of the lines' quantity × unit price, in the token's smallest
 *  unit; undefined when any line's quantity or unit price cannot be read. A
 *  figure for a review to show beside the payment: no check holds the two
 *  equal, and the payment the commitment carries is what moves. */
export function pricedLinesSum(lines: readonly PricedLine[]): bigint | undefined {
    let sum = 0n;
    for (const line of lines) {
        if (line.quantity === undefined || line.unitPrice === undefined) return undefined;
        sum += line.quantity * line.unitPrice;
    }
    return sum;
}

/**
 * The designer's utility-token pin, read from a process design's composed clauses:
 * the value of the first composed clause whose spec declares a denomination
 * pin (`specDenominationPinField`: process-design-scoped, of the denomination
 * article, with exactly one designer-filled `address-hex` field), when it is
 * a well-formed address. The spec's shape is the whole routing rule: ANY
 * clause declaring it pins, under any field name, including one this code
 * has never seen. The pin survives the value-free process design build and is part
 * of the processDesignHash: the process design's one-token tailoring.
 *
 * Undefined = unpinned (the buyer's payment-token pick, else the seller's
 * default, denominates) or spec cache cold.
 */
export function readUtilityTokenPin(
    clauses: ClauseFields,
    specs: SpecSource,
): `0x${string}` | undefined {
    const clauseKey = composedClauseWhere(clauses, specs, (spec) => specDenominationPinField(spec) !== undefined);
    const field = clauseKey ? specDenominationPinField(specs.get(clauseKey)!) : undefined;
    const value = clauseKey && field ? clauses[clauseKey]?.[field] : undefined;
    return isAddressHex(value) ? value : undefined;
}

/** The composed clause sets of a hydrated process design, each keyed by clause
 *  key: its design-scoped clauses, where a denomination pin composes once,
 *  then each agreement's own (`agreementClauses`: the registered agreement's
 *  clauses with the entry's fills merged over them field by field). No key
 *  stands in the design-scoped set and in an agreement's: hydration refuses
 *  such a design (`assertClauseKeysAtOneLevel`). */
export function designClauseSets(hydrated: HydratedProcessDesign): ClauseFields[] {
    return [
        ...(hydrated.processDesign.processDesignClauses ? [hydrated.processDesign.processDesignClauses] : []),
        ...hydrated.processDesign.agreements.map((entry) => agreementClauses(hydrated, entry)),
    ];
}

/** The designers' utility-token pins across the given composed clause sets
 *  (`designClauseSets` of each process design), each distinct address once,
 *  whatever its casing: a designer's registered fact, never a bundled token
 *  list. Every clause is read from the spec its key names
 *  (`readUtilityTokenPin`). */
export function readUtilityTokenPins(clauseSets: Iterable<ClauseFields>, specs: SpecSource): `0x${string}`[] {
    const pins: `0x${string}`[] = [];
    for (const clauses of clauseSets) {
        const pin = readUtilityTokenPin(clauses, specs);
        if (pin && !pins.some((p) => hexEqual(p, pin))) pins.push(pin);
    }
    return pins;
}

/**
 * The fields of one clause the checkout walk fills MECHANICALLY, whatever
 * the buyer enters, read from the clause's spec: the field its priced-lines
 * mark names (`fillPricedLines`) and every field it derives
 * (`block.checkout.derives`, `fillCheckoutDerivations`). A fillable surface
 * subtracts these: rendering a buyer input the walk will overwrite is a
 * false affordance, not a fill. Empty for an unloaded spec. The instantiated
 * process design's hash and the orders an order follows are no field here: they
 * are the agreement format's provenance and topology leaves
 * (`Agreement.provenance`, `Agreement.follows`), which the process design walk
 * writes, never a clause.
 */
export function mechanicallyFilledFieldNames(spec: ProjectionSpecView | undefined): Set<string> {
    if (!spec) return new Set();
    const priced = specPricedLines(spec);
    return new Set([
        ...(priced ? [priced.field] : []),
        ...Object.keys(specCheckoutDerivations(spec)),
    ]);
}

/**
 * The content fields of one clause the BUYER fills at checkout, in the spec's
 * own order, derived from the fetched spec and never stored: every field
 * named in no fills list (`block.design.fills`, `block.checkout.catalogueFills`,
 * `block.checkout.profileFills`), in no catalog measure
 * (`block.checkout.catalogueMeasures`), in no mark the checkout walk fills
 * (`mechanicallyFilledFieldNames`), and not a blinding field, whose value
 * tooling draws. A clause that signs the empty anchor (`emptyAnchor`) has
 * none: its fields are the shape of what is attested while the process is
 * open.
 */
export function buyerFieldNames(spec: ProjectionSpecView): readonly string[] {
    if (spec.emptyAnchor === true) return [];
    const sourced = new Set([
        ...specDesignFills(spec),
        ...specCatalogFills(spec),
        ...specProfileFills(spec),
        ...Object.keys(specCatalogueMeasures(spec)),
        ...mechanicallyFilledFieldNames(spec),
    ]);
    return spec.fields.filter((f) => !sourced.has(f.name) && f.blinding !== true).map((f) => f.name);
}

/** The buyer's values for one scope of `fillBuyerFields`: `fields` by the
 *  bare field name a spec declares, and `byClause` by the clause's key, then
 *  by the field name that clause's spec declares. A field name is defined only
 *  within one clause's spec, so a bare name serves an order only where exactly
 *  one of its composed clauses makes that field the buyer's. */
export interface BuyerFieldSet {
    fields?: Readonly<Record<string, unknown>>;
    byClause?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/** The buyer's values for `fillBuyerFields`: `all` for every order of the
 *  process, `byOrder` for one order (by its node id). For one clause's field
 *  the order's own scope wins over `all`, and within a scope a value
 *  addressed by clause wins over a bare name. */
export interface BuyerFieldValues {
    all?: BuyerFieldSet;
    byOrder?: Readonly<Record<string, BuyerFieldSet>>;
}

/** A required buyer field left without a value. */
interface MissingBuyerField { nodeId: string; clauseKey: string; clauseId: string; field: string }
/** A value for a field no composed clause makes the buyer's: with its order
 *  when it was given for one, and its clause when it was addressed to one. */
interface RefusedBuyerValue { nodeId?: string; clauseKey?: string; field: string }
/** A composed clause whose spec was not fetched. */
interface UnreadClauseSpec { nodeId: string; clauseKey: string }
/** A bare field name that more than one clause of an order makes the buyer's. */
interface AmbiguousBuyerField { nodeId: string; field: string; clauses: readonly { clauseKey: string; clauseId: string }[] }

/** Why `fillBuyerFields` refused: each required buyer field left without a
 *  value; each value for a field no composed clause makes the buyer's (with
 *  its order when it was given for one order, and its clause when it was
 *  addressed to one); each bare field name that more than one clause of an
 *  order makes the buyer's and that is not addressed to each of them by
 *  clause; and each composed clause whose spec was not fetched. */
export class BuyerFieldsError extends Error {
    constructor(
        readonly missing: readonly MissingBuyerField[],
        readonly refused: readonly RefusedBuyerValue[],
        readonly unread: readonly UnreadClauseSpec[],
        readonly ambiguous: readonly AmbiguousBuyerField[],
    ) {
        super([
            ...unread.map((u) => `${u.nodeId}: no spec fetched for clause ${u.clauseKey}`),
            ...missing.map((m) => `${m.nodeId}: ${m.clauseId} (${m.clauseKey}) field "${m.field}" is the buyer's and has no value`),
            ...refused.map((r) => `${r.nodeId ? `${r.nodeId}: ` : ""}a value for "${r.field}"${r.clauseKey ? ` addressed to clause ${r.clauseKey}` : ""}, which no composed clause makes the buyer's`),
            ...ambiguous.map((a) => `${a.nodeId}: a value for "${a.field}" by its bare name, which ${a.clauses.map((c) => `${c.clauseId} (${c.clauseKey})`).join(" and ")} each make the buyer's; address it to each clause by its key`),
        ].join("; "));
        this.name = "BuyerFieldsError";
    }
}

/**
 * Fill the buyer's checkout fields of every order by the field names each
 * fetched spec declares (`buyerFieldNames`), never by a clause's id or name.
 * `orders` are the orders as planned (`planProcessOrders`: each node id and
 * its clause map). A value addressed by clause key goes to that clause alone.
 * A value under a bare field name goes to the one composed clause of an order
 * that makes the field the buyer's. Returns, per node id, clause key → the
 * buyer's values only, ready to merge into that order's overrides.
 *
 * Throws `BuyerFieldsError`, naming each failure: a required buyer field with
 * no value (one the order already carries, or a spec `default`, counts as
 * filled); a value for a field no composed clause makes the buyer's (another
 * actor's, the walk's, or no clause's at all), or addressed to a clause the
 * order does not compose; a per-order value for an order not given; a bare
 * name that more than one clause of an order makes the buyer's, unless every
 * one of those clauses has a value addressed to it by key; and a composed
 * clause whose spec was not fetched.
 */
export function fillBuyerFields(
    orders: readonly { nodeId: string; clauses: ClauseFields }[],
    specs: SpecSource,
    values: BuyerFieldValues,
): Record<string, ClauseFields> {
    const missing: MissingBuyerField[] = [];
    const refused: RefusedBuyerValue[] = [];
    const unread: UnreadClauseSpec[] = [];
    const ambiguous: AmbiguousBuyerField[] = [];
    const shared = values.all ?? {};
    // What some order makes the buyer's: a shared value under any other bare
    // name, or for any other (clause, field), is refused.
    const buyerAnywhere = new Set<string>();
    const buyerAnywhereByClause = new Set<string>();
    const filled: Record<string, ClauseFields> = {};
    for (const { nodeId, clauses } of orders) {
        const own = values.byOrder?.[nodeId] ?? {};
        // Each read spec's buyer fields, and the clauses of this order that
        // make each field name the buyer's.
        const read: { clauseKey: string; spec: ProjectionSpecView; buyer: Set<string>; existing: Record<string, unknown> }[] = [];
        const holders = new Map<string, { clauseKey: string; clauseId: string }[]>();
        for (const [clauseKey, existing] of Object.entries(clauses)) {
            const spec = specs.get(clauseKey as Hex);
            if (!spec) {
                unread.push({ nodeId, clauseKey });
                continue;
            }
            const buyer = new Set(buyerFieldNames(spec));
            read.push({ clauseKey, spec, buyer, existing });
            for (const name of buyer) {
                holders.set(name, [...(holders.get(name) ?? []), { clauseKey, clauseId: spec.clauseId }]);
                buyerAnywhere.add(name);
                buyerAnywhereByClause.add(`${clauseKey}\u0000${name}`);
            }
        }
        // A null given is no value, as an absent one is.
        const addressed = (clauseKey: string, name: string): unknown =>
            ownValue(own.byClause?.[clauseKey], name) ?? ownValue(shared.byClause?.[clauseKey], name) ?? undefined;
        const bare = (name: string): unknown => ownValue(own.fields, name) ?? ownValue(shared.fields, name) ?? undefined;
        // A bare name more than one clause makes the buyer's reaches none of
        // them, and is refused unless each is addressed by key.
        const unclear = new Set<string>();
        for (const [name, held] of holders) {
            if (held.length < 2 || bare(name) === undefined) continue;
            unclear.add(name);
            if (held.some((h) => addressed(h.clauseKey, name) === undefined)) ambiguous.push({ nodeId, field: name, clauses: held });
        }
        const out: ClauseFields = {};
        for (const { clauseKey, spec, buyer, existing } of read) {
            const fill: Record<string, unknown> = {};
            for (const field of spec.fields) {
                if (!buyer.has(field.name)) continue;
                const value = ownValue(own.byClause?.[clauseKey], field.name)
                    ?? (unclear.has(field.name) ? undefined : ownValue(own.fields, field.name))
                    ?? ownValue(shared.byClause?.[clauseKey], field.name)
                    ?? (unclear.has(field.name) ? undefined : ownValue(shared.fields, field.name))
                    ?? undefined;
                if (value !== undefined) fill[field.name] = value;
                else if (unclear.has(field.name)) continue; // named under `ambiguous`
                else if (field.required && field.default === undefined && (ownValue(existing, field.name) ?? undefined) === undefined) {
                    missing.push({ nodeId, clauseKey, clauseId: spec.clauseId, field: field.name });
                }
            }
            if (Object.keys(fill).length > 0) out[clauseKey] = fill;
        }
        for (const field of Object.keys(own.fields ?? {})) if (!holders.has(field)) refused.push({ nodeId, field });
        for (const [clauseKey, given] of Object.entries(own.byClause ?? {})) {
            const buyer = read.find((r) => r.clauseKey === clauseKey)?.buyer;
            for (const field of Object.keys(given)) if (!buyer?.has(field)) refused.push({ nodeId, clauseKey, field });
        }
        filled[nodeId] = out;
    }
    const known = new Set(orders.map((o) => o.nodeId));
    for (const [nodeId, own] of Object.entries(values.byOrder ?? {})) {
        if (known.has(nodeId)) continue;
        for (const field of Object.keys(own.fields ?? {})) refused.push({ nodeId, field });
        for (const [clauseKey, given] of Object.entries(own.byClause ?? {})) {
            for (const field of Object.keys(given)) refused.push({ nodeId, clauseKey, field });
        }
    }
    for (const field of Object.keys(shared.fields ?? {})) if (!buyerAnywhere.has(field)) refused.push({ field });
    for (const [clauseKey, given] of Object.entries(shared.byClause ?? {})) {
        for (const field of Object.keys(given)) {
            if (!buyerAnywhereByClause.has(`${clauseKey}\u0000${field}`)) refused.push({ clauseKey, field });
        }
    }
    if (missing.length > 0 || refused.length > 0 || unread.length > 0 || ambiguous.length > 0) {
        throw new BuyerFieldsError(missing, refused, unread, ambiguous);
    }
    return filled;
}

/** One catalog measure as a number: the line's catalog-item field, when it
 *  is a finite, non-negative number. Anything else is a missing measure. */
function lineMeasure(line: ProcessDesignCheckoutLineItem, from: string): number | undefined {
    const value = (line.catalogItem as Record<string, unknown> | undefined)?.[from];
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** The value a declared measure takes over the order's lines, or undefined
 *  when it is missing. `"sum"`: Σ item value × quantity, missing when any line
 *  lacks the item value (a partial sum would understate the order).
 *  `"single-unit"`: the item's value when the order is one unit (one line,
 *  quantity 1), missing otherwise. No line, no value: nothing is invented. */
function combineMeasure(lines: readonly ProcessDesignCheckoutLineItem[], measure: CatalogueMeasure): number | undefined {
    if (lines.length === 0) return undefined;
    if (measure.combine === "single-unit") {
        return lines.length === 1 && lines[0].quantity === 1 ? lineMeasure(lines[0], measure.from) : undefined;
    }
    let sum = 0;
    for (const line of lines) {
        const value = lineMeasure(line, measure.from);
        if (value === undefined) return undefined;
        sum += value * line.quantity;
    }
    return sum;
}

/**
 * Fold the order's catalog measures onto every composed clause that
 * declares them (`block.checkout.catalogueMeasures`, read from the spec each
 * composed key names, never a clause id or a field name). Each declared
 * clause field is read from its declared catalog-item field (`from`) on each
 * line's `catalogItem` and combined as declared (`CatalogueMeasure`). A
 * measure the lines cannot supply stays MISSING: the field is not written,
 * and nothing invents a number for it, while a measure they supply replaces
 * a value the clause already holds: the figure signed is the catalog's, never
 * one entered beside it. A required field left empty is then named by
 * `missingCatalogueMeasures`, and the checkout refuses the order. A no-op for
 * a clause declaring no measure, so the same call serves the root and every
 * sub-order.
 */
export function fillCatalogueMeasures(
    clauses: ClauseFields,
    lines: readonly ProcessDesignCheckoutLineItem[],
    specs: SpecSource,
): ClauseFields {
    return writeClauseNumbers(clauses, specs, (spec) => {
        const written: Record<string, number> = {};
        for (const [field, measure] of Object.entries(specCatalogueMeasures(spec))) {
            const value = combineMeasure(lines, measure);
            if (value !== undefined) written[field] = value;
        }
        return written;
    });
}

/** Replace the values of each composed clause whose spec the source holds with
 *  what `valuesOf` gives from the values it holds. A clause with no spec, or
 *  for which it gives undefined, is left as it was. */
function foldClauses(
    clauses: ClauseFields,
    specs: SpecSource,
    valuesOf: (held: Record<string, unknown>, spec: ProjectionSpecView, clauseKey: Hex) => Record<string, unknown> | undefined,
): ClauseFields {
    let out = clauses;
    for (const clauseKey of Object.keys(clauses) as Hex[]) {
        const spec = specs.get(clauseKey);
        if (!spec) continue;
        const values = valuesOf(out[clauseKey] ?? {}, spec, clauseKey);
        if (values !== undefined) out = { ...out, [clauseKey]: values };
    }
    return out;
}

/** Write onto each composed clause whose spec the source holds the numbers
 *  `compute` gives for it, from its spec and the values it holds. A clause
 *  with no spec, or with nothing computed, is left as it was. */
function writeClauseNumbers(
    clauses: ClauseFields,
    specs: SpecSource,
    compute: (spec: ProjectionSpecView, values: Record<string, unknown>) => Record<string, number>,
): ClauseFields {
    return foldClauses(clauses, specs, (held, spec) => {
        const written = compute(spec, held);
        return Object.keys(written).length === 0 ? undefined : { ...held, ...written };
    });
}

/** A required catalog measure the order's lines could not supply: the
 *  clause, its field, and the catalog-item field it is read from. */
export interface MissingCatalogueMeasure {
    clauseKey: Hex;
    field: string;
    from: string;
}

/**
 * Every REQUIRED field a composed clause declares as a catalog measure that
 * is still empty after the fill — a measure no item supplied. The checkout
 * walk refuses an order with any, naming the measure instead of a spec path,
 * as it refuses a rate item whose quantity does not resolve (the sign gate's
 * validator would refuse the required field anyway). An optional measure is
 * never named: its absence is a valid committed state.
 */
export function missingCatalogueMeasures(
    clauses: ClauseFields,
    specs: SpecSource,
): MissingCatalogueMeasure[] {
    const missing: MissingCatalogueMeasure[] = [];
    for (const clauseKey of Object.keys(clauses) as Hex[]) {
        const spec = specs.get(clauseKey);
        if (!spec) continue;
        for (const [field, measure] of Object.entries(specCatalogueMeasures(spec))) {
            const declared = spec.fields.find((f) => f.name === field);
            const value = clauses[clauseKey]?.[field];
            if (declared?.required && (value === undefined || value === null || value === "")) {
                missing.push({ clauseKey, field, from: measure.from });
            }
        }
    }
    return missing;
}

/**
 * Fold the catalog-authored class values onto their leaves. For each
 * clause the order composes with catalog-authored fields (freight-class /
 * hazmat / cold-chain, …, discovered by `block.checkout.catalogueFills`, never
 * by name), write the first line's authored values — restricted to the spec's
 * DECLARED catalog-authored subset (`specCatalogFills`), the same
 * discipline as the profile fold — a homogeneous-order assumption (mixed
 * classes are a multi-ORDER concern per the aggregate model). Absent when no
 * line carries declared values for that clause. The declared subset is the
 * composed clause's own (its spec, read by its key).
 */
export function fillClassClauses(
    clauses: ClauseFields,
    lines: ProcessDesignCheckoutLineItem[],
    specs: SpecSource,
): ClauseFields {
    return foldClauses(clauses, specs, (held, spec, clauseKey) => {
        const line = lines.find(
            (li) => li.clauseValues?.[clauseKey] && Object.keys(li.clauseValues[clauseKey]).length > 0,
        );
        return withAuthored(held, line?.clauseValues?.[clauseKey], specCatalogFills(spec));
    });
}

/** The values a clause holds with its stored ones folded in: only the
 *  `declared` fields that hold a value, under the process design's pins.
 *  Undefined when none does. */
function withAuthored(
    held: Record<string, unknown>,
    stored: Record<string, unknown> | undefined,
    declared: readonly string[],
): Record<string, unknown> | undefined {
    const authored = Object.fromEntries(
        Object.entries(stored ?? {}).filter(([k, v]) => declared.includes(k) && isGiven(v) && v !== ""),
    );
    return Object.keys(authored).length === 0 ? undefined : mergeUnderProcessDesign(held, authored);
}

/** Merge authored master data UNDER the process design's committed values: a field
 *  the process design already carries (a designer's `design.fills` pin) is a term and
 *  WINS; authored values fill the gaps. A process design entry that is empty text or
 *  not given (`isGiven`) does not count as a pin: it cannot shadow authored data. */
function mergeUnderProcessDesign(
    processDesign: Record<string, unknown>,
    authored: Record<string, unknown>,
): Record<string, unknown> {
    const pins = Object.fromEntries(
        Object.entries(processDesign).filter(([, v]) => isGiven(v) && v !== ""),
    );
    return { ...authored, ...pins };
}

/**
 * Fold the seller's PROFILE-authored clause values onto their leaves. For each
 * clause the order composes with profile-authored fields (dimweight's divisor,
 * a declared credential id, …, discovered by `block.checkout.profileFills`,
 * never by name), write the seller's stored values — restricted to the spec's
 * DECLARED profile-authored subset (`specProfileFills`), with the process design's
 * committed terms winning over authored data. Absent when the seller stores no
 * values for that clause. The seller-level sibling of `fillClassClauses`
 * (catalog = what is sold, profile = who sells). The declared subset is the
 * composed clause's own (its spec, read by its key).
 */
export function fillProfileClauses(
    clauses: ClauseFields,
    profileValues: Readonly<Record<string, Record<string, unknown>>> | undefined,
    specs: SpecSource,
): ClauseFields {
    if (!profileValues) return clauses;
    return foldClauses(clauses, specs, (held, spec, clauseKey) =>
        withAuthored(held, profileValues[clauseKey], specProfileFills(spec)));
}

// ── Checkout derivations: the open rule registry ───────────────────────────
//
// A clause declares the content fields the checkout COMPUTES in
// `block.checkout.derives`: for each field, the rule (`rule`, a name in the
// registry below) and the rule's inputs by the rule's own input names, each
// read from a field of the same clause (`{ field }`, after the catalog and
// profile folds) or from the order's catalog items (`{ from, combine }`, as a
// catalog measure combines). The KEY is a rule the spec names, never a sector,
// a clause id or a field name, the same open axis as the rate-quantity
// sources. A rule with no entry derives nothing: the field stays as it was.
//
// The one rule the SDK ships is stated on `registerCheckoutDerivation`.

/** The inputs a derivation rule reads, each a finite number or undefined
 *  when its declared source holds none. */
export type CheckoutDerivationInputs = Readonly<Record<string, number | undefined>>;

/** A derivation rule: the field's value from its inputs, or undefined when
 *  it cannot be derived (the field is then left as it was). */
export type CheckoutDerivationRule = (inputs: CheckoutDerivationInputs) => number | undefined;

function deriveDimensionalWeight(inputs: CheckoutDerivationInputs): number | undefined {
    const { mass, length, width, height, divisor } = inputs;
    if (![mass, length, width, height, divisor].every((v) => v !== undefined && v > 0)) return undefined;
    const roundCm = (mm: number) => Math.ceil(mm / 10) * 10;
    const volumeMm3 = roundCm(length!) * roundCm(width!) * roundCm(height!);
    return Math.max(mass!, Math.ceil(volumeMm3 / divisor!));
}

const DERIVATIONS = new Map<string, CheckoutDerivationRule>([
    ["dimensional-weight", deriveDimensionalWeight],
]);

/** Register a derivation rule under the name a spec's `block.checkout.derives`
 *  entry gives it. Last write wins — the registry's extension point: a rule
 *  a stranger's clause names lands here without touching checkout code.
 *
 *  The SDK ships one rule, `dimensional-weight`: billed = max(gross mass,
 *  volumetric), where volumetric = packaged volume ÷ divisor and each packaged
 *  dimension is rounded up to the next whole centimeter first. Its inputs are
 *  `mass` (grams), `length`, `width`, `height` (millimeters) and `divisor`.
 *  It derives nothing when any input is missing or not positive: the greater
 *  of two weights is unknown while one is, and with no divisor dimensional
 *  weight does not apply.
 *  @public */
export function registerCheckoutDerivation(rule: string, derive: CheckoutDerivationRule): void {
    DERIVATIONS.set(rule, derive);
}

/** A number read from a committed value: a finite number or a decimal string
 *  (the amount grammar, with an optional minus). `"0x10"` and `"1e3"` are no
 *  decimal strings, and no number is read from them. */
function finiteOf(value: unknown): number | undefined {
    const n = typeof value === "number" ? value
        : typeof value === "string" && isDecimalAmountString(value.replace(/^-/, "")) ? Number(value) : NaN;
    return Number.isFinite(n) ? n : undefined;
}

/**
 * Compute every field a composed clause derives (`block.checkout.derives`,
 * read through `specCheckoutDerivations`), each by its declared rule over its
 * declared inputs: a field of the same clause, read from the values in hand,
 * or a catalog measure combined over the order's lines (`combineMeasure`). A
 * rule the registry does not hold, or one that cannot derive from the inputs,
 * leaves the field as it was. Reads no clause id and no field name, so a
 * stranger's clause deriving under other names derives as the reference one
 * does. A no-op for a clause that derives nothing.
 */
export function fillCheckoutDerivations(
    clauses: ClauseFields,
    lines: readonly ProcessDesignCheckoutLineItem[],
    specs: SpecSource,
): ClauseFields {
    return writeClauseNumbers(clauses, specs, (spec, values) => {
        const written: Record<string, number> = {};
        for (const [field, derivation] of Object.entries(specCheckoutDerivations(spec))) {
            const rule = DERIVATIONS.get(derivation.rule);
            if (!rule) continue;
            const inputs = Object.fromEntries(Object.entries(derivation.inputs).map(([name, input]) =>
                [name, "field" in input ? finiteOf(values[input.field]) : combineMeasure(lines, input)]));
            const value = rule(inputs);
            if (value !== undefined && Number.isFinite(value)) written[field] = value;
        }
        return written;
    });
}

/**
 * Fill every value the checkout folds onto an order's clauses, wherever
 * composed — the catalog measures each spec declares, the class leaves
 * (catalog-sourced), the profile leaves (seller master data), then the
 * derived fields (`fillCheckoutDerivations`, which read the values the folds
 * just wrote). Each fill is a no-op when its clause isn't composed, so the
 * same call serves the root and every sub-order.
 */
export function fillDerivedClauses(
    clauses: ClauseFields,
    lines: ProcessDesignCheckoutLineItem[],
    specs: SpecSource,
    profileValues?: Readonly<Record<string, Record<string, unknown>>>,
): ClauseFields {
    return fillCheckoutDerivations(
        fillProfileClauses(
            fillClassClauses(
                fillCatalogueMeasures(clauses, lines, specs),
                lines,
                specs,
            ),
            profileValues,
            specs,
        ),
        lines,
        specs,
    );
}

// ── Contributor pricing context ─────────────────────────────────────────────

/** The pricing slice of a seller's catalog projection — the structural
 *  subset the checkout planning reads (any richer catalog projection passes
 *  structurally). */
export interface PricingCatalog {
    address: string;
    items: CatalogItemMetadata[];
    /** The seller's PROFILE-authored clause values (seller master data:
     *  dimweight's divisor, a declared credential id), keyed clause key →
     *  field → value. Folded onto composed profile-sourced leaves at
     *  checkout by `fillProfileClauses`. */
    profileClauseValues?: Readonly<Record<string, Record<string, unknown>>>;
}

/** The seller's profile-authored clause values, looked up by the order's
 *  seller address from the checkout's catalog projections. Undefined when
 *  the seller stores none — profile-sourced leaves then stay unfilled. */
export function profileValuesFor(
    seller: `0x${string}`,
    catalogs: readonly PricingCatalog[],
): Readonly<Record<string, Record<string, unknown>>> | undefined {
    return catalogs.find((c) => hexEqual(c.address, seller))?.profileClauseValues;
}

// ── Sub-order seller plan (the per-clause binding cursor) ──────────────────

/** The binding slice of a bound process design — the hydrated process design (process design
 *  plus each agreement's registered agreement) and the adopting seller's
 *  co-seller bindings (any richer projection passes structurally). */
export interface BoundProcessDesignPlanInput {
    hydratedProcessDesign: HydratedProcessDesign;
    coSellerBindings: readonly CoSellerBinding[];
}

/**
 * Topologically order a process design's non-root orders and resolve each one's
 * seller from the seller's co-seller bindings. A clause shared by sibling
 * orders draws distinct wallets by commit order (the per-clause cursor), so the
 * ordering is significant and must match the checkout's commit order. When a
 * binding names fewer wallets than there are orders, its last wallet takes
 * every order past them. `seller`
 * is `null` when the process design binds no co-seller for that order's clause.
 * `itemId` is the item the binding names for that seller in the seller's own
 * catalog (`CoSellerBinding.itemIds`), or `null` when it names none.
 *
 * Throws when the topology has a cycle (a sub-order's parents are
 * unresolvable) — the same guard the checkout relies on.
 */
export function planSubOrderSellers(
    bound: BoundProcessDesignPlanInput,
): Array<{ node: PlannedProcessOrder; seller: `0x${string}` | null; itemId: string | null }> {
    const { processDesign } = bound.hydratedProcessDesign;
    const rootId = rootAgreementOf(processDesign).id;
    // Commit order (throws on a cyclic topology — the guard the checkout
    // relies on), then the sub-orders are everything but the root.
    const ordered = planProcessOrders(bound.hydratedProcessDesign).filter((node) => node.nodeId !== rootId);
    const byId = new Map(processDesign.agreements.map((entry) => [entry.id, entry]));
    const cursor = new Map<string, number>();
    return ordered.map((node) => {
        // The agreement's own clauses — its registered agreement's — never
        // the process-design-scoped terms every order carries.
        const entry = byId.get(node.nodeId) as ProcessDesignAgreement;
        const nodeClauses = Object.keys(agreementClauses(bound.hydratedProcessDesign, entry)).map((k) => k.toLowerCase());
        const binding = bound.coSellerBindings.find((cb) => nodeClauses.includes(cb.clauseKey.toLowerCase()));
        if (!binding || binding.addresses.length === 0) return { node, seller: null, itemId: null };
        const bindingKey = binding.clauseKey.toLowerCase();
        const c = cursor.get(bindingKey) ?? 0;
        cursor.set(bindingKey, c + 1);
        const seller = binding.addresses[Math.min(c, binding.addresses.length - 1)] as `0x${string}`;
        return { node, seller, itemId: binding.itemIds?.[seller.toLowerCase()] ?? null };
    });
}

// ── Live contributor pricing ────────────────────────────────────────────────

/** A sub-order's full pricing statement — the ONE figure set both the cart
 *  breakdown (display) and the checkout walk (commit) read, so they cannot
 *  drift. `billedQuantity × unitPrice = payment` always holds, making the
 *  committed line item replay the payment with no reference back to the
 *  (mutable) catalog. */
export interface SubOrderPricing {
    /** The catalog item priced — the item the binding names for the
     *  contributor, else the contributor's first available item; null when
     *  there is none to price from. */
    item: CatalogItemMetadata | null;
    /** The payment the buyer signs, in the token's smallest unit. 0n when
     *  unpriceable (no item, a listed price that is not an exact amount, or
     *  a rate quantity that doesn't resolve). */
    payment: bigint;
    /** The committed line-item quantity: 1 for fixed items; for rate items
     *  the billed count — per STARTED unit, max(1, ceil(resolvedUnits)). */
    billedQuantity: number;
    /** The committed line-item unitPrice: the full payment for fixed items;
     *  the per-unit rate for rate items. */
    unitPrice: bigint;
    /** The raw resolved units before per-started-unit rounding (e.g. 4.2 km)
     *  — display only; null for fixed items or when unresolvable. */
    resolvedUnits: number | null;
    /** Why the pricing is 0n, when it is. `named-item-not-offered`: the
     *  binding names an item the contributor's catalog no longer offers
     *  (deleted, re-added under a new id, or marked unavailable) — the
     *  surface refuses the order, never prices another item in its place.
     *  `unpriceable-price`: the item's listed price is not an amount in the
     *  amount grammar (`isDecimalAmountString`), is zero, or carries a fraction
     *  finer than the token's decimals; the surface refuses the order. */
    issue?: "no-item" | "unresolvable-quantity" | "named-item-not-offered" | "unpriceable-price";
}

/** A catalog item's listed price in the token's smallest unit, exactly; null
 *  when it is not in the amount grammar (`isDecimalAmountString`) or holds
 *  more significant fraction digits than `decimals`. `parseUnits` alone would
 *  read `""` as zero and round such a fraction. The one conversion of a
 *  listed price: `resolveSubOrderPricing` calls it, and so does any surface
 *  that prices a catalog line, so the buyer signs the listed figure or none. */
export function listedPriceInSmallestUnit(price: string, decimals: number): bigint | null {
    if (!isDecimalAmountString(price)) return null;
    const fraction = (price.split(".")[1] ?? "").replace(/0+$/, "");
    if (fraction.length > decimals) return null;
    return parseUnits(price, decimals);
}

/**
 * Price a sub-order from its contributor's OWN catalog — the lead included.
 * The process design carries no payment (it's a runtime value), so the figure is
 * resolved LIVE from the pricing seller's catalog — the same path the
 * delivery leg uses, minus the picker. The item is the one the binding
 * names for this contributor (`itemId`, from `planSubOrderSellers`), looked
 * up by id in the contributor's own catalog; with none named, the
 * contributor's first available item (catalog categories are seller-authored
 * free-form values, never a closed set this code may branch on).
 *
 * A `pricingPolicy: "rate"` item prices as rate × quantity, the quantity
 * resolved through the rate-quantity-source registry from the order's OWN
 * clause fields (e.g. committed geolocation endpoints) or the buyer's
 * checkout-entered units — billed per started unit, so a quantity of zero (a
 * distance inside one cell) bills one. A quantity that is negative or no
 * finite number is unresolvable, as none is. An unresolvable quantity
 * yields payment 0n + `issue`, and the surface refuses to commit (FigaroCore
 * refuses a payment of zero at commit regardless).
 */
export function resolveSubOrderPricing(args: {
    node: Pick<PlannedProcessOrder, "clauses">;
    seller: `0x${string}`;
    sellerCatalogs: readonly PricingCatalog[];
    tokenDecimals: number;
    specs: SpecSource;
    /** The buyer's entered units for this node (`CHECKOUT_QUANTITY_SOURCE`
     *  source's input), when the surface collected one. */
    checkoutQuantity?: number;
    /** The item the binding names for this seller in its own catalog; absent
     *  or null when it names none. */
    itemId?: string | null;
}): SubOrderPricing {
    const catalog = args.sellerCatalogs.find(
        (c) => hexEqual(c.address, args.seller),
    );
    const item = catalog?.items.find((i) =>
        i.available !== false && (!isGiven(args.itemId) || i.id === args.itemId)) ?? null;
    const refused = (issue: NonNullable<SubOrderPricing["issue"]>): SubOrderPricing =>
        ({ item, payment: 0n, billedQuantity: 1, unitPrice: 0n, resolvedUnits: null, issue });
    // A named item the catalog that was read no longer offers is a refusal,
    // never the first available item in its place.
    if (!item) return refused(catalog && isGiven(args.itemId) ? "named-item-not-offered" : "no-item");
    // The listed price, exactly, in the token's smallest unit: a price
    // outside the amount grammar, or finer than the token's decimals, is a
    // refusal, never coerced or rounded into another price. So is a price of
    // zero: FigaroCore refuses a payment of zero.
    const unitPrice = listedPriceInSmallestUnit(item.price, args.tokenDecimals);
    if (unitPrice === null || unitPrice === 0n) {
        return refused("unpriceable-price");
    }
    if (item.pricingPolicy !== "rate") {
        return { item, payment: unitPrice, billedQuantity: 1, unitPrice, resolvedUnits: null };
    }
    const resolver = getRateQuantityResolver(item.rateQuantitySource);
    // The quantity is read from the values the agreement commits: the
    // order's fields with each spec's declared defaults filled
    // (`buildOrderAgreement`), so a field the buyer left at its default
    // prices as it is signed.
    const committed = Object.fromEntries(
        Object.entries(args.node.clauses).map(([clauseKey, data]) =>
            [clauseKey, withSpecDefaults(args.specs, clauseKey as Hex, data)]),
    );
    const units = resolver?.({
        clauses: committed,
        checkoutQuantity: args.checkoutQuantity,
        specs: args.specs,
    }) ?? null;
    if (units === null || !Number.isFinite(units) || units < 0) {
        return refused("unresolvable-quantity");
    }
    const billedQuantity = Math.max(1, Math.ceil(units));
    return {
        item,
        payment: unitPrice * BigInt(billedQuantity),
        billedQuantity,
        unitPrice,
        resolvedUnits: units,
    };
}

// ── The rate-quantity-source → resolver registry ────────────────────────────
//
// A rate-priced catalog item declares WHERE its billed quantity comes from
// (`rateQuantitySource`) — an OPEN axis, the same discipline as the field
// `format` registry: the KEY is a semantic the item declares, never a sector,
// a clause id, or a component name. The pricing site consults it wherever a
// rate item prices; a source with no entry resolves to null and the surface
// refuses to price the item (resolved-empty = absence, never a fallback).
//
// The three sources the SDK ships are stated on `registerRateQuantitySource`.
//
// Crow-flies distance and window-hours are the derivations available from
// committed data alone; a ROUTED distance (a maps API) is an external source —
// a future composition tenant that fills where composed, registered via
// `registerRateQuantitySource` without touching this file.

/** @public pending consumer: an out-of-file resolver tenant (a routed-distance
 *  composition against a maps API) types its context with this; remove the tag
 *  when the first such tenant lands. The in-file derivations (checkout-quantity,
 *  order-geodistance, booking-window) already consume it. */
export interface RateQuantityContext {
    /** The order's clause fields (process design values + checkout fills), keyed by
     *  clause id — the same map the agreement commits. */
    clauses: ClauseFields;
    /** The buyer's entered units for this order, when the surface collected
     *  one (the "checkout-quantity" source's input). */
    checkoutQuantity?: number;
    /** The consumer's loaded-spec window — how a resolver finds fields by
     *  declaration, never by clause id. */
    specs: SpecSource;
}

/** Resolve the item's raw quantity in the rate's unit — possibly fractional
 *  (billing rounds per started unit at the ONE pricing site). Null when the
 *  quantity cannot be resolved from this order. */
export type RateQuantityResolver = (ctx: RateQuantityContext) => number | null;

function resolveCheckoutQuantity(ctx: RateQuantityContext): number | null {
    const q = ctx.checkoutQuantity;
    return typeof q === "number" && Number.isFinite(q) && q > 0 ? q : null;
}

/** The route's two endpoints, origin first, as the clause's spec marks them
 *  (`block.checkout.endpoints`), or undefined. Each marked field names a
 *  declared sibling in `formatFromField`, and that sibling's committed value
 *  is geohash. The sibling's value is read as committed, never through a
 *  default `resolveInputFormat` would fall back to: the caller passes the
 *  values the agreement signs, with the spec's defaults already filled
 *  (`withSpecDefaults`), so a standard the buyer left at its declared
 *  default arrives here as that default, and a standard committed empty or
 *  absent declares no format. A clause with no mark has no endpoints,
 *  whatever its fields look like. */
function markedEndpoints(
    spec: ProjectionSpecView,
    values: Record<string, unknown> | undefined,
): { from: string; to: string } | undefined {
    const mark = specEndpoints(spec);
    const pair = mark && specMarkedFields(spec, [mark.from, mark.to]);
    if (!mark || !pair) return undefined;
    const declared = new Set(spec.fields.map((f) => f.name));
    const geohash = pair.every((f) => f.type === "string"
        && typeof f.formatFromField === "string"
        && declared.has(f.formatFromField)
        && ownValue(values, f.formatFromField) === GEOHASH_FORMAT);
    return geohash ? { from: mark.from, to: mark.to } : undefined;
}

/** The two signed values of the fields `mark` names, when exactly one clause
 *  of the order is marked and both are non-empty strings; null otherwise. */
function soleMarkedStringPair(
    ctx: RateQuantityContext,
    mark: (spec: ProjectionSpecView, values: Record<string, unknown>) => readonly [string, string] | undefined,
): [string, string] | null {
    const pairs: [unknown, unknown][] = [];
    for (const [clauseKey, values] of Object.entries(ctx.clauses)) {
        const spec = ctx.specs.get(clauseKey as Hex);
        if (!spec) continue;
        const marked = mark(spec, values);
        if (marked) pairs.push([values[marked[0]], values[marked[1]]]);
    }
    if (pairs.length !== 1) return null;
    const [first, second] = pairs[0]!;
    if (typeof first !== "string" || typeof second !== "string" || !first || !second) {
        return null;
    }
    return [first, second];
}

function resolveOrderGeodistance(ctx: RateQuantityContext): number | null {
    // Exactly one clause of the order may mark its endpoints: with none, or
    // with two or more, no spec says which distance the order means, and the
    // quantity is unresolvable, never junk-priced. A standard other than
    // geohash marks no geohash endpoints, so its codes are never read as
    // geohash.
    const pair = soleMarkedStringPair(ctx, (spec, values) => {
        const marked = markedEndpoints(spec, values);
        return marked && [marked.from, marked.to];
    });
    if (!pair) return null;
    const [from, to] = pair;
    try {
        return geohashCentroidDistanceKm(from, to);
    } catch {
        // Malformed committed code — unresolvable, never junk-priced.
        return null;
    }
}

/** The format a string field declares for an ISO 8601 date-time, the one the
 *  content validator enforces (`validate.ts`). */
const ISO_DATETIME_FORMAT = "iso-datetime";

/** The window's start and end, as the clause's spec marks them
 *  (`block.checkout.timeWindow`), or undefined. Both marked fields declare
 *  the date-time format statically (`format: "iso-datetime"`), the one the
 *  validator enforces, so their signed values are date-times. A clause with
 *  no mark has no window, whatever its fields look like. */
function markedTimeWindow(spec: ProjectionSpecView): { start: string; end: string } | undefined {
    const mark = spec.hints?.timeWindow;
    if (!mark) return undefined;
    const pair = specMarkedFields(spec, [mark.start, mark.end]);
    return pair?.every((f) => f.type === "string" && f.format === ISO_DATETIME_FORMAT) ? { start: mark.start, end: mark.end } : undefined;
}

function resolveBookingWindowHours(ctx: RateQuantityContext): number | null {
    // Exactly one clause of the order may mark a window: with none, or with
    // two or more, no spec says which window the order means, and the
    // quantity is unresolvable, never junk-priced.
    const pair = soleMarkedStringPair(ctx, (spec) => {
        const marked = markedTimeWindow(spec);
        return marked && [marked.start, marked.end];
    });
    if (!pair) return null;
    const [start, end] = pair;
    const startMs = Date.parse(start);
    const endMs = Date.parse(end);
    // Malformed date-time or a non-positive window is unresolvable — the pricing
    // site refuses to price rather than junk-price (resolved-empty = absence).
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
        return null;
    }
    return (endMs - startMs) / 3_600_000; // ms → hours (fractional; billing rounds per started hour)
}

/** The source whose quantity the buyer enters at checkout. A surface names it
 *  to offer the buyer the input. */
export const CHECKOUT_QUANTITY_SOURCE = "checkout-quantity";

/** The sources the SDK ships, each with its resolver and its label. */
const SHIPPED_SOURCES: readonly { source: string; resolve: RateQuantityResolver; label: string }[] = [
    { source: CHECKOUT_QUANTITY_SOURCE, resolve: resolveCheckoutQuantity, label: "Entered at checkout" },
    { source: "order-geodistance", resolve: resolveOrderGeodistance, label: "Distance between the order's committed endpoints (km)" },
    { source: "booking-window", resolve: resolveBookingWindowHours, label: "Hours from the order's committed schedule window" },
];

const REGISTRY = new Map(SHIPPED_SOURCES.map(({ source, resolve }) => [source, resolve]));

/** Human labels for registered sources — REGISTRY DATA like a clause spec's
 *  title, not frontend copy: an authoring surface enumerating the sources
 *  (the wizard's rate-source picker) renders these, falling back to the
 *  source id for an unlabeled tenant. */
const LABELS = new Map(SHIPPED_SOURCES.map(({ source, label }) => [source, label]));

/** Register a resolver for a declared quantity source. Last write wins —
 *  the registry's extension point: a routed-distance composition registers
 *  here without touching checkout code. An
 *  optional human label surfaces the tenant on authoring pickers.
 *
 *  A rate-priced catalog item declares where its billed quantity comes from
 *  (`rateQuantitySource`). A source with no entry resolves to null, and the
 *  item is not priced. The SDK ships three sources:
 *
 *  - `checkout-quantity`: the buyer enters the units at checkout.
 *  - `order-geodistance`: the great-circle distance in km between the
 *    centroids of the order's two committed geohash endpoints. The endpoints
 *    are the two fields a clause's spec marks in `block.checkout.endpoints`
 *    (`from`, `to`), never fields found by their shape, a field name or a
 *    clause id. Each marked field names a declared sibling in
 *    `formatFromField`, and that sibling's committed value must be `geohash`.
 *    The distance is read only when exactly one composed clause marks its
 *    endpoints.
 *  - `booking-window`: the hours between the two instants of the order's
 *    committed window. The window is the start and the end a clause's spec
 *    marks in `block.checkout.timeWindow` (`start`, `end`); both marked
 *    fields declare `format: "iso-datetime"`. The hours are read only when
 *    exactly one composed clause marks a window and its end is after its
 *    start.
 *
 *  In every other case the quantity is unresolvable and the item is not
 *  priced. A clause with no mark yields no quantity, whatever its fields
 *  look like.
 *  @public */
export function registerRateQuantitySource(
    source: string,
    resolver: RateQuantityResolver,
    options: { label?: string } = {},
): void {
    REGISTRY.set(source, resolver);
    if (options.label) LABELS.set(source, options.label);
}

/** Enumerate the registered quantity sources — the authoring picker's data
 *  source, so a permissionlessly registered tenant surfaces with zero
 *  picker-code changes. Label falls back to the source id. */
export function listRateQuantitySources(): { source: string; label: string }[] {
    return Array.from(REGISTRY.keys()).map((source) => ({
        source,
        label: LABELS.get(source) ?? source,
    }));
}

/** The resolver for a declared quantity source, or null — the pricing site
 *  treats a missing tenant as unresolvable. */
export function getRateQuantityResolver(
    source: string | undefined,
): RateQuantityResolver | null {
    if (!source) return null;
    return REGISTRY.get(source) ?? null;
}
