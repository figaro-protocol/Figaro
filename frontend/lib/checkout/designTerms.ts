/**
 * designTerms — a registered process design read as terms, before any seller
 * is bound and before any buyer fills anything.
 *
 * For each agreement of the design, in the design's own order, and for the
 * terms that belong to the whole design (`assemblyClauses`), this lists every
 * clause whose spec is loaded, grouped by its article (`block.design.article`),
 * and for each content field: who fills it, the designer's value where the
 * design sets one, whether it is private, and the later stages a party attests
 * while the process is open.
 *
 * Who fills a field is checkout's own derivation, called the way checkout
 * calls it, so the two cannot drift: the designer (`block.design.fills`), the
 * seller's catalog (`catalogueFills` and the item measures
 * `catalogueMeasures` reads), the seller's profile (`profileFills`), the
 * checkout walk (`mechanicallyFilledFieldNames`, per agreement only, as in
 * `deriveAgreementGroups`), and the buyer: the complement no list names
 * (`buyerAuthoredFields`). A blinding field is drawn by tooling and is no
 * term, so it is not listed.
 *
 * What is shown of a clause's values is only what its public form keeps
 * (`publicForm`, the SDK's one rule for a public surface): a clause whose spec
 * declares a private field is withheld whole, so none of its values shows.
 *
 * Open world: every read is through the spec the clause's key names, and
 * nothing branches on a clause's name or key. A clause whose spec is not
 * loaded is left out, and an agreement whose registered agreement does not
 * carry what the design names is left out; either sets `incomplete`, so a
 * page can say the network could not be read in full. Nothing stands in.
 */
import {
    agreementClauses,
    boundAgreement,
    mechanicallyFilledFieldNames,
    processDesignFollows,
    publicForm,
    type HydratedProcessDesign,
} from "@figaro-protocol/sdk";
import { fieldCarriesPrivate, type FieldSpec } from "@figaro-protocol/sdk/clauses";
import {
    clauseCatalogFills,
    clauseDesignFills,
    clauseProfileFills,
    clauseWitnessStages,
    describeClause,
    getClauseSpec,
    specSource,
} from "@/lib/shared/clauseSpecSource";
import { ZERO_ADDRESS } from "@/lib/shared/evm";
import { buyerAuthoredFields, clauseCatalogueMeasureFields } from "@/lib/checkout/checkoutDerivations";

/** Who fills a content field: the designer, the seller's catalog, the
 *  seller's profile, the checkout walk, or the buyer. */
export type FieldFiller = "designer" | "catalog" | "profile" | "checkout" | "buyer";

export interface TermField {
    name: string;
    label: string;
    description: string | null;
    filledBy: FieldFiller;
    /** The value the design sets, rendered through the spec; null where the
     *  design sets none, and for every field of a withheld clause. */
    designerValue: string[] | null;
    /** The field is private: once filled, only its fingerprint is published. */
    private: boolean;
}

export interface StageTerms {
    stage: number;
    fields: Array<{ name: string; label: string; private: boolean }>;
}

export interface ClauseTerms {
    clauseKey: string;
    title: string;
    description: string;
    /** The clause signs no content at commit (`emptyAnchor`): its fields are
     *  the shape of what is attested while the process is open. */
    commitsNoContent: boolean;
    /** The clause's public form withholds its content (`publicForm`): the
     *  page names its fields and shows none of its values. */
    withheld: boolean;
    fields: TermField[];
    /** The declared later stages (`spec.stages`). */
    stages: StageTerms[];
}

export interface ArticleTerms {
    /** `block.design.article`; empty for a clause that declares none. */
    article: string;
    clauses: ClauseTerms[];
}

export interface AgreementTerms {
    id: string;
    /** Its place in the design's own order, from 1. */
    position: number;
    /** The registered agreement's own name, when its designer wrote one. */
    name: string | null;
    summary: string | null;
    /** The places, in the design's order, of the agreements this one
     *  follows (`processDesignFollows`); empty when it follows none. */
    follows: number[];
    articles: ArticleTerms[];
}

export interface DesignTerms {
    /** The terms of the whole process design, folded into every agreement. */
    processTerms: ArticleTerms[];
    agreements: AgreementTerms[];
    /** An agreement or a clause was left out because it could not be read. */
    incomplete: boolean;
}

const NO_FIELDS: ReadonlySet<string> = new Set();

const labelOf = (field: FieldSpec) => field.label ?? field.name;

function stageTerms(fields: readonly FieldSpec[]): StageTerms["fields"] {
    return fields
        .filter((f) => f.blinding !== true)
        .map((f) => ({ name: f.name, label: labelOf(f), private: fieldCarriesPrivate(f) }));
}

/** The clauses of a clause map as their public form keeps them
 *  (`publicForm`): a withheld clause's `data` is undefined. `publicForm`
 *  reads only the clauses, so the agreement it is handed names no parties. */
function publicClauses(clauses: Record<string, Record<string, unknown>>): Map<string, Record<string, unknown> | undefined> {
    const form = publicForm({
        version: "a1",
        buyer: ZERO_ADDRESS,
        seller: ZERO_ADDRESS,
        clauses: Object.entries(clauses).map(([clause, data]) => ({ clause: clause as `0x${string}`, data: data ?? {} })),
    }, specSource());
    return new Map(form.clauses.map((c) => [c.clause, c.data]));
}

/** One clause as terms, or null when its spec is not loaded. `data` is the
 *  clause's public form: undefined when it is withheld. */
function clauseTerms(clauseKey: string, data: Record<string, unknown> | undefined, mechanical: ReadonlySet<string>): ClauseTerms | null {
    const spec = getClauseSpec(clauseKey);
    if (!spec) return null;
    const design = new Set(clauseDesignFills(clauseKey));
    const catalog = new Set([...clauseCatalogFills(clauseKey), ...clauseCatalogueMeasureFields(clauseKey)]);
    const profile = new Set(clauseProfileFills(clauseKey));
    const buyer = new Set(buyerAuthoredFields(clauseKey, mechanical).map((f) => f.name));
    const withheld = data === undefined;
    // The spec is loaded, so `describeClause` reads it, never its fallback.
    // A withheld clause has no values to describe.
    const valued = new Map(withheld ? [] : describeClause(clauseKey, data).fields.map((f) => [f.name, f.values]));
    const stages = clauseWitnessStages(clauseKey).map(({ stage, fields }) => ({ stage, fields: stageTerms(fields) }));
    if (spec.emptyAnchor === true) {
        return { clauseKey, title: spec.title, description: spec.description, commitsNoContent: true, withheld, fields: [], stages };
    }
    const fields = spec.fields.flatMap((field): TermField[] => {
        const filledBy: FieldFiller | null = design.has(field.name) ? "designer"
            : catalog.has(field.name) ? "catalog"
            : profile.has(field.name) ? "profile"
            : mechanical.has(field.name) ? "checkout"
            : buyer.has(field.name) ? "buyer"
            : null;
        // Only a blinding field falls to no one: tooling draws it.
        if (filledBy === null) return [];
        // A value shows only where the designer fills the field: any other
        // value a design document carries is no term of the design.
        const designerValue = filledBy === "designer" ? valued.get(field.name) ?? null : null;
        return [{
            name: field.name,
            label: labelOf(field),
            description: field.description ?? null,
            filledBy,
            designerValue,
            private: fieldCarriesPrivate(field),
        }];
    });
    return { clauseKey, title: spec.title, description: spec.description, commitsNoContent: false, withheld, fields, stages };
}

/** Clauses grouped by article, in the order each article first appears. */
function byArticle(clauses: ClauseTerms[]): ArticleTerms[] {
    const groups = new Map<string, ClauseTerms[]>();
    for (const clause of clauses) {
        const article = getClauseSpec(clause.clauseKey)?.block?.design.article ?? "";
        groups.set(article, [...(groups.get(article) ?? []), clause]);
    }
    return Array.from(groups, ([article, list]) => ({ article, clauses: list }));
}

/** A clause map as terms; reports whether any clause was left out. */
function termsOf(clauses: Record<string, Record<string, unknown>>, mechanicalOf: (clauseKey: string) => ReadonlySet<string>) {
    const shown = publicClauses(clauses);
    const read = Object.keys(clauses).map((key) => clauseTerms(key, shown.get(key), mechanicalOf(key)));
    const kept = read.filter((c): c is ClauseTerms => c !== null);
    return { articles: byArticle(kept), leftOut: kept.length < read.length };
}

/** A registered process design read as terms (see the header). */
export function projectDesignTerms(hydrated: HydratedProcessDesign): DesignTerms {
    let incomplete = false;
    // The design's own terms: checkout reads them without the walk's
    // mechanical fields (`deriveAgreementGroups`), and so does this.
    const process = termsOf(hydrated.assembly.assemblyClauses ?? {}, () => NO_FIELDS);
    incomplete ||= process.leftOut;
    const entries = hydrated.assembly.agreements;
    const positionOf = new Map(entries.map((entry, i) => [entry.id, i + 1]));
    const agreements = entries.flatMap((entry, i): AgreementTerms[] => {
        let clauses: Record<string, Record<string, unknown>>;
        let doc: ReturnType<typeof boundAgreement>;
        try {
            doc = boundAgreement(hydrated, entry);
            clauses = agreementClauses(hydrated, entry);
        } catch {
            // The design names what its registered agreement does not carry:
            // a failed read, never an empty agreement.
            incomplete = true;
            return [];
        }
        const terms = termsOf(clauses, (key) => mechanicallyFilledFieldNames(specSource().get(key as `0x${string}`)));
        incomplete ||= terms.leftOut;
        return [{
            id: entry.id,
            position: i + 1,
            name: doc.name ?? null,
            summary: doc.summary ?? doc.description ?? null,
            follows: processDesignFollows(entry).flatMap((id) => positionOf.get(id) ?? []),
            articles: terms.articles,
        }];
    });
    return { processTerms: process.articles, agreements, incomplete };
}
