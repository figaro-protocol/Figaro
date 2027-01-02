/**
 * checkoutDerivations — the checkout review's pure derivations, lifted out
 * of the view's render path (they were recompute-every-render IIFEs): the
 * multi-order price breakdown and the per-order agreement review rows.
 * Everything here is a pure function of its inputs — the SAME sdk fills and
 * plans the commit walk runs, so what the buyer reviews equals what
 * commits; the view memoizes the calls.
 */
import {
    CHECKOUT_QUANTITY_SOURCE,
    fillProfileClauses,
    listedPriceInSmallestUnit,
    mechanicallyFilledFieldNames,
    planSubOrderSellers,
    profileValuesFor,
    rootAgreementOf,
    resolveSubOrderPricing,
    agreementClauses,
    specCatalogueMeasures,
    type SubOrderPricing,
} from "@figaro-protocol/sdk";
import { displayNameForAddress } from "@/lib/registries/memberListing";
import {
    clauseCatalogFills,
    clauseDesignFills,
    clauseProfileFills,
    getClauseSpec,
    specSource,
    clauseTitleOrKey,
} from "@/lib/shared/clauseSpecSource";
import type { ClauseFields } from "@/lib/shared/clauseFields";
import { fieldLabel } from "@/lib/shared/fieldLabel";
import { calculateBonds } from "@figaro-protocol/sdk";
import type { FieldSpec } from "@figaro-protocol/sdk/clauses";

type PlanProcessDesign = Parameters<typeof planSubOrderSellers>[0];
type PricingCatalogs = Parameters<typeof resolveSubOrderPricing>[0]["sellerCatalogs"];
type ListingCatalogs = Parameters<typeof displayNameForAddress>[0];

/** A candidate pick (the buyer's manual choice or a race winner's) — the
 *  structural shape both surfaces share; no component type crosses into lib. */
export interface CandidatePick {
    seller: `0x${string}`;
    price: string;
    item?: { name: string };
}

/** Compact, spec-agnostic value summary of a clause's composed fields — the
 *  leaf scalar/enum values the buyer actually chose ("delivery",
 *  "zone-wifi"), joined for inline display. Empty objects (runtime anchors
 *  like a proof clause) and booleans summarize to "" — title-only rows. */
function clauseValueSummary(fields: unknown): string {
    const leaves: string[] = [];
    const walk = (value: unknown): void => {
        if (value === null || value === undefined || value === "") return;
        if (Array.isArray(value)) { value.forEach(walk); return; }
        if (typeof value === "object") { Object.values(value as Record<string, unknown>).forEach(walk); return; }
        if (typeof value === "boolean") return;
        leaves.push(String(value));
    };
    walk(fields);
    return leaves.join(" · ");
}

export interface KitBreakdown {
    /** `refusal`: the sentence the buyer reads for a row the checkout walk
     *  refuses (its pricing carries an `issue`); such a row has no payment. */
    rows: Array<{ name: string; payment: bigint; nodeId?: string; pricing?: SubOrderPricing; refusal?: string }>;
    /** The sum of every row, or null while any row is refused: a sum would
     *  count the refused row as zero. */
    total: bigint | null;
    /** Every row's refusal, in row order; empty when every row is priced. */
    refusals: string[];
}

/**
 * The sentence the buyer reads for a listed price no buyer can sign exactly
 * (`listedPriceInSmallestUnit` returns null): a sub-order's item here, and a
 * cart line or a picked item on the checkout page.
 */
export function unpriceablePriceRefusal(sellerName: string, itemName: string, price: string): string {
    return `${sellerName} lists "${itemName}" at "${price}", which is not an amount this token can carry. This order cannot be placed.`;
}

/**
 * The sentence the buyer reads for a sub-order whose pricing carries an
 * `issue` (`resolveSubOrderPricing`): the order cannot be placed, and the
 * checkout walk refuses it. Null for a priced row. `name` is the co-seller
 * as the breakdown names it.
 */
export function pricingRefusal(name: string, pricing: SubOrderPricing): string | null {
    const unit = pricing.item?.rateUnit ?? "unit";
    switch (pricing.issue) {
        case undefined:
            return null;
        case "named-item-not-offered":
            return `The seller named an item from ${name} for this order, and ${name} no longer offers it. This order cannot be placed.`;
        case "no-item":
            return `${name} offers no available item for this order, or its catalog could not be read. This order cannot be placed.`;
        case "unpriceable-price":
            return unpriceablePriceRefusal(name, pricing.item?.name ?? "", pricing.item?.price ?? "");
        case "unresolvable-quantity":
            // The buyer enters this quantity: the input is beside the row.
            return pricing.item?.rateQuantitySource === CHECKOUT_QUANTITY_SOURCE
                ? `Enter the number of ${unit}s ${name} bills for this order.`
                : `Priced by rate (${unit}), but this order carries no value its quantity source can read.`;
    }
}

/**
 * A sub-order's pricing at the buyer's own amount per unit, where its seller
 * lists in another token: that amount replaces the listed one and the billed
 * quantity stands. With no amount, or with a pricing that resolved no item,
 * the pricing is returned as it is. The shown breakdown and the commit walk
 * both price through this.
 */
export function pricedByBuyer(listed: SubOrderPricing, unitPrice: bigint | undefined): SubOrderPricing {
    return unitPrice === undefined || !listed.item || listed.issue
        ? listed
        : { ...listed, unitPrice, payment: unitPrice * BigInt(listed.billedQuantity) };
}

/**
 * Multi-order price transparency: the buyer pays the lead's cut plus every
 * contributor's cut, each priced LIVE from that contributor's own catalog.
 * Built from the SAME planSubOrderSellers + resolveSubOrderPricing the
 * commit walks (same checkout-entered quantities included), so the shown
 * figures — rate derivations and all — equal what commits. Null for a
 * single-order process design (no breakdown to show).
 */
export function deriveKitBreakdown(args: {
    pickedProcessDesign: PlanProcessDesign | undefined;
    leadAddress: `0x${string}`;
    sellerCatalogs: ListingCatalogs & PricingCatalogs;
    cartTotal: bigint;
    clauseFills: Record<string, Record<string, Record<string, unknown>>>;
    subOrderQuantities: Record<string, Parameters<typeof resolveSubOrderPricing>[0]["checkoutQuantity"]>;
    /** The buyer's amount per unit, in the process denomination, for a bound
     *  sub-order whose seller lists in another token — keyed by node id; the
     *  commit walk reads the same map. Absent ⇒ the listed price stands. */
    subOrderUnitPrices: Record<string, bigint>;
    tokenDecimals: number;
    /** A race winner's overlay for its node — its price is already in the
     *  process denomination. */
    raceOutcome: { nodeId: string; selection: CandidatePick } | null;
    /** The buyer's manual pick for an unbound node, at the amount the buyer
     *  signs for it. */
    sellerSelection: CandidatePick | null;
}): KitBreakdown | null {
    const processDesign = args.pickedProcessDesign;
    if (!processDesign || processDesign.hydratedProcessDesign.processDesign.agreements.length <= 1) return null;
    const nameOf = (addr: `0x${string}`) => displayNameForAddress(args.sellerCatalogs, addr);
    let plan: ReturnType<typeof planSubOrderSellers>;
    try {
        plan = planSubOrderSellers(processDesign);
    } catch {
        return null;
    }
    // A picked price the token does not carry exactly is refused, never rounded.
    const pickedRow = (pick: CandidatePick): KitBreakdown["rows"][number] => {
        const name = nameOf(pick.seller);
        const payment = listedPriceInSmallestUnit(pick.price, args.tokenDecimals);
        return payment === null
            ? { name, payment: 0n, refusal: unpriceablePriceRefusal(name, pick.item?.name ?? "", pick.price) }
            : { name, payment };
    };
    const rows: KitBreakdown["rows"] = [
        { name: nameOf(args.leadAddress), payment: args.cartTotal },
        ...plan.map(({ node, seller, itemId }) => {
            if (seller) {
                // The buyer's checkout fills join the node BEFORE pricing —
                // a rate source (order-geodistance) derives from clause
                // content, and process designs arrive value-free by construction.
                // Same merge the commit walk performs, so shown = committed.
                const listed = resolveSubOrderPricing({
                    node: { clauses: { ...node.clauses, ...args.clauseFills[node.nodeId] } },
                    seller, sellerCatalogs: args.sellerCatalogs, tokenDecimals: args.tokenDecimals,
                    specs: specSource(),
                    checkoutQuantity: args.subOrderQuantities[node.nodeId],
                    // The item the seller's binding names for this co-seller;
                    // gone from its catalog, the row carries the refusal.
                    itemId: itemId ?? undefined,
                });
                // The buyer's translated amount per unit replaces the listed
                // one; the billed quantity stands.
                const pricing = pricedByBuyer(listed, args.subOrderUnitPrices[node.nodeId]);
                const name = nameOf(seller);
                const refusal = pricingRefusal(name, pricing);
                return { name, payment: pricing.payment, nodeId: node.nodeId, pricing, ...(refusal ? { refusal } : {}) };
            }
            // Unbound node: the buyer's checkout-time choice fills it — the
            // shown figure is the SAME selection the commit will use. A
            // race winner overlays the manual pick for its node (matching
            // the commit mapping's overlay order); its price is already in
            // the process denomination.
            if (args.raceOutcome && args.raceOutcome.nodeId === node.nodeId) {
                return pickedRow(args.raceOutcome.selection);
            }
            return args.sellerSelection
                ? pickedRow(args.sellerSelection)
                : { name: "(choose below)", payment: 0n };
        }),
    ];
    const refusals = rows.flatMap((r) => (r.refusal ? [r.refusal] : []));
    return {
        rows,
        total: refusals.length > 0 ? null : rows.reduce((s, r) => s + r.payment, 0n),
        refusals,
    };
}

export interface AgreementGroup {
    key: string;
    label: string;
    /** `clauseKey` is the key the process design composed for the clause — every
     *  spec read the row makes is keyed on it.
     *  `fields` is the buyer's field complement for THIS row — the spec's
     *  content fields named in no fills list (`buyerAuthoredFields`, with the
     *  walk's mechanical fills for a per-order row) — the ONE list the form
     *  renders and the place-order gate checks; `fillable` is that list being
     *  non-empty on a clause that is not a process log. */
    clauses: Array<{ clauseKey: string; values: string; data: Record<string, unknown>; fields: readonly FieldSpec[]; fillable: boolean }>;
}

/** One clause's row of an agreement group: its values, and the buyer's field
 *  complement `buyerFields`, which makes the row fillable when it is
 *  non-empty on a clause that is not a process log. */
function clauseRow(clauseKey: string, fields: unknown, buyerFields: readonly FieldSpec[]): AgreementGroup["clauses"][number] {
    return {
        clauseKey,
        values: clauseValueSummary(fields as Parameters<typeof clauseValueSummary>[0]),
        data: fields as Record<string, unknown>,
        fields: buyerFields,
        fillable: getClauseSpec(clauseKey)?.emptyAnchor !== true && buyerFields.length > 0,
    };
}

/**
 * The per-order agreement review rows: every order in the process design — root +
 * sub-orders — surfaced for review, each clause rendering its COMPOSED
 * values, spec-driven. Every clause the agreement carries is listed, since
 * the buyer signs each one. The profile fold and
 * the mechanical-fill subtraction are the SAME ones the order build applies,
 * so the buyer reviews what will actually commit. Every spec read is EXACT —
 * the spec the clause's key names, never another spec of the same name: a
 * stranger's spec of the same name declares nothing about this process design's
 * clause.
 */
export function deriveAgreementGroups(args: {
    pickedProcessDesign: PlanProcessDesign | undefined;
    leadAddress: `0x${string}`;
    sellerCatalogs: ListingCatalogs & Parameters<typeof profileValuesFor>[1];
}): AgreementGroup[] {
    const { pickedProcessDesign, leadAddress, sellerCatalogs } = args;
    if (!pickedProcessDesign) return [];
    const hydrated = pickedProcessDesign.hydratedProcessDesign;
    const orders = hydrated.processDesign.agreements;
    const nameOf = (addr: `0x${string}`) => displayNameForAddress(sellerCatalogs, addr);
    let plan: ReturnType<typeof planSubOrderSellers> = [];
    if (orders.length > 1) {
        try { plan = planSubOrderSellers(pickedProcessDesign); } catch { plan = []; }
    }
    const sellerOf = new Map(plan.map(({ node, seller }) => [node.nodeId, seller]));
    let rootId: string | undefined;
    try { rootId = rootAgreementOf(hydrated.processDesign).id; } catch { rootId = undefined; }
    // PROCESS DESIGN CLAUSES first — its process-design-scoped clauses (a
    // denomination pin, a dispute forum), reviewed and buyer-filled ONCE;
    // the checkout walk folds them into every agreement, so every party
    // signs them. Same fillable rules as per-order clauses; keyed by the
    // reserved group key "processDesign" (never an order id of the process design).
    const processDesignClauseFills: Record<string, Record<string, unknown>> = hydrated.processDesign.processDesignClauses ?? {};
    const processDesignGroup: AgreementGroup[] = Object.keys(processDesignClauseFills).length === 0 ? [] : [{
        key: "processDesign",
        label: "Process design clauses (every agreement)",
        clauses: Object.entries(processDesignClauseFills)
            .map(([clauseKey, fields]) => {
            // Every fills list is FIELD-level, not clause-level: a clause the
            // designer tailored (a pinned geocoder, a consent document) can
            // still carry transaction particulars the buyer fills here — it
            // is fillable iff the buyer's field complement is non-empty.
            return clauseRow(clauseKey, fields, buyerAuthoredFields(clauseKey));
        }),
    }];
    return [...processDesignGroup, ...orders.map((entry, i) => {
        // The agreement's clauses: its registered agreement's, with the
        // entry's own fills merged over them.
        const order = { id: entry.id, clauses: agreementClauses(hydrated, entry) };
        // The lead seller takes the root order alone: the SDK's root
        // (`rootAgreementOf`), the first entry that follows nothing. A later
        // entry that follows nothing is a sub-order, and its seller is the
        // one `planSubOrderSellers` binds — the seller the walk commits.
        const assigned = entry.id === rootId ? leadAddress : sellerOf.get(String(order.id));
        // Fold the assigned seller's PROFILE master data (dimweight's
        // divisor, a declared credential id) onto the preview leaves —
        // the same fold the order build applies, so the buyer reviews
        // what will actually commit (and can Verify a declared
        // credential before placing the order).
        const previewClauses = fillProfileClauses(
            order.clauses,
            assigned ? profileValuesFor(assigned, sellerCatalogs) : undefined,
            specSource(),
        );
        return {
            key: String(order.id ?? i),
            label: assigned ? nameOf(assigned) : "(to be assigned)",
            // The process design's own clause order.
            clauses: (Object.keys(order.clauses) as `0x${string}`[])
                .map((clauseKey) => {
                    const fields = previewClauses[clauseKey];
                    // A GENERAL clause's fields are transaction particulars
                    // the buyer fills here — every content field named in no
                    // fills list: not the designer's tailoring (from the
                    // process design), not the seller's catalog items, not the
                    // seller's standing declarations (the profile), not a
                    // field the walk fills mechanically. The complement is
                    // FIELD-granular, so a clause the seller's catalog fills
                    // in part still offers the buyer its own fields; a
                    // clause that signs the empty anchor (its spec's
                    // `emptyAnchor`: content attested at runtime) is never
                    // fillable. A COMPOSING clause's content
                    // fields ARE fillable; its block.checkout.compositionFields
                    // are no content and the checkout collects none of them.
                    // Less the fields the checkout walk fills MECHANICALLY (the
                    // priced lines a spec marks, the fields it derives): a buyer
                    // input the walk would overwrite is a false affordance, so a
                    // clause whose declared fields are ALL mechanical is not
                    // fillable. Read from this key's spec, never a field name.
                    return clauseRow(clauseKey, fields, buyerAuthoredFields(clauseKey, mechanicallyFilledFieldNames(specSource().get(clauseKey))));
                }),
        };
    })];
}

/**
 * The buyer's field complement: the fields of a clause the checkout OFFERS the
 * buyer — the spec's content fields named in NO fills list. The spec's rule is
 * field-granular (`clauseBlockBinding`: the buyer owns every content field no
 * phase's actor fills, derived as the complement, never stored): subtracted
 * are the designer's tailoring (`block.design.fills`, already valued on the
 * process design), the seller's catalog items (`block.checkout.catalogueFills`, and
 * the item measures `block.checkout.catalogueMeasures` reads), the seller's
 * standing declarations (`block.checkout.profileFills`) and, for a
 * per-order row, the fields the checkout walk fills mechanically
 * (`mechanicalFields`, the planner's own set). ONE list — the form renders it
 * and the place-order gate below checks it, so the sign gate can never demand
 * a term the form never offered. Read from the EXACT spec the clause's key
 * names: another spec of the same name changes no field offered here.
 */
export function buyerAuthoredFields(clauseKey: string, mechanicalFields: ReadonlySet<string> = NO_FIELDS): readonly FieldSpec[] {
    const sourced = new Set([
        ...clauseDesignFills(clauseKey),
        ...clauseCatalogFills(clauseKey),
        ...clauseCatalogueMeasureFields(clauseKey),
        ...clauseProfileFills(clauseKey),
        ...mechanicalFields,
    ]);
    // A blinding field falls to no one's form: tooling draws its value
    // (`withCheckoutBlinding`), so it is never a buyer's term to fill.
    return (getClauseSpec(clauseKey)?.fields ?? []).filter((f) => !sourced.has(f.name) && f.blinding !== true);
}

/** No field: the set a clause's reading subtracts when the checkout walk fills none. */
export const NO_FIELDS: ReadonlySet<string> = new Set();

/** The content fields a clause reads from its order's catalog items
 *  (`block.checkout.catalogueMeasures`), from the exact spec its key names. */
export function clauseCatalogueMeasureFields(clauseKey: string): readonly string[] {
    const spec = specSource().get(clauseKey as `0x${string}`);
    return spec ? Object.keys(specCatalogueMeasures(spec)) : [];
}

/** A value counts as filled when it is present and non-empty — the same
 *  emptiness the off-chain validator treats as "missing". */
export function isFilledValue(value: unknown): boolean {
    if (value === undefined || value === null || value === "") return false;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length > 0;
    return true;
}

/** A clause's values with one field set, or without it when `value` is empty (`isFilledValue`): a
 *  form that clears a field leaves nothing of it, so the content is the one never filled. */
export function withFieldValue(values: Readonly<Record<string, unknown>> | undefined, field: string, value: unknown): Record<string, unknown> {
    const next = { ...values };
    if (isFilledValue(value)) next[field] = value;
    else delete next[field];
    return next;
}

/** Clause values with every empty field and every clause left holding nothing
 *  taken out (`isFilledValue`): what a form of a member's own values holds from
 *  the moment it loads them, so what it saves needs no second pass. */
export function filledClauseValues(values: ClauseFields): ClauseFields {
    return Object.fromEntries(Object.entries(values).flatMap(([clauseKey, data]) => {
        const kept = Object.entries(data).filter(([, value]) => isFilledValue(value));
        return kept.length > 0 ? [[clauseKey, Object.fromEntries(kept)]] : [];
    }));
}

/** Whether the buyer must fill this field before the order can be signed:
 *  REQUIRED, with no spec `default` (the agreement build applies declared
 *  defaults), and of a type the form renders a control for — a `bigint` defers
 *  to its producing surface at design time, so it is never demanded here. */
function isDemandedOfBuyer(field: FieldSpec): boolean {
    if (!field.required || field.default !== undefined) return false;
    return field.type !== "bigint";
}

/** The values of ONE process-design-scoped clause as checkout writes them into every
 *  order: the designer's values (`processDesignClauses`, the design fills) are the
 *  floor and the buyer's entries fill only the buyer's fields — a buyer entry
 *  never stands where a designer's value stands. The sign gate refuses a
 *  changed designer value anyway (`designerValueIssues`); this keeps the form
 *  and the walk from ever showing one. */
export function mergeProcessDesignClauseFills(
    designerValues: Readonly<Record<string, unknown>> | undefined,
    buyerFills: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
    return { ...(buyerFills ?? {}), ...(designerValues ?? {}) };
}

/** One required buyer fill still empty, named the way the buyer reads it. */
export interface MissingFill {
    groupKey: string;
    groupLabel: string;
    clauseKey: string;
    clauseTitle: string;
    fieldName: string;
    fieldLabel: string;
}

/**
 * Every REQUIRED buyer fill still empty across the reviewed orders —
 * the check the off-chain validator makes at the sign gate, made HERE, before
 * the wallet opens, in the buyer's own words. Without it an unfilled term
 * reaches the gate and comes back as a spec-path dump ("$.acceptanceBasis:
 * required field is missing"), which is a developer's sentence, not a buyer's.
 *
 * Spec-routed and clause-agnostic: a value already composed on the process design (or
 * folded from the seller's profile) counts as filled, and a field carrying a
 * spec `default` is never demanded — the agreement build applies it.
 */
export function unfilledRequiredFills(
    groups: readonly AgreementGroup[],
    fills: Record<string, Record<string, Record<string, unknown>>>,
): MissingFill[] {
    const missing: MissingFill[] = [];
    for (const group of groups) {
        for (const clause of group.clauses) {
            if (!clause.fillable) continue;
            const values = { ...clause.data, ...(fills[group.key]?.[clause.clauseKey] ?? {}) };
            for (const field of clause.fields) {
                if (!isDemandedOfBuyer(field)) continue;
                if (isFilledValue(values[field.name])) continue;
                missing.push({
                    groupKey: group.key,
                    groupLabel: group.label,
                    clauseKey: clause.clauseKey,
                    clauseTitle: clauseTitleOrKey(clause.clauseKey),
                    fieldName: field.name,
                    fieldLabel: fieldLabel(field),
                });
            }
        }
    }
    return missing;
}

/**
 * Each order's buyer bond, one swap leg each, in the breakdown's row order:
 * the amounts the funding panel quotes (`useFundingMargin.marginFor`) and the
 * legs the checkout signs (`quoteBuyerFunding`). A process of one order has no
 * breakdown and one leg, its whole lock. Null while any amount is unknown or
 * any row is refused: nothing is quoted on it.
 */
export function buyerBondLegs(kitBreakdown: KitBreakdown | null, lockedTotal: bigint | null): bigint[] | null {
    if (kitBreakdown) {
        return kitBreakdown.total === null
            ? null
            : kitBreakdown.rows.map((row) => calculateBonds(row.payment, row.payment).buyerBond);
    }
    return lockedTotal === null ? null : [lockedTotal];
}
