/**
 * Catalog clause-value validation — the off-chain validation gate for the product master
 * data a member fills per item (freight class, hazmat, cold-chain, …).
 *
 * Open-world and clause-agnostic: no clause is named. Each entry in an item's
 * `clauseValues` map is validated against that clause's REGISTERED spec via the
 * same `validateContent` the sign/attest paths use — one validator, one source
 * of truth. Requires the clause-spec cache warm (`useClauseSpecs`); a clause
 * key whose spec isn't loaded is skipped (resolved-empty), never failed.
 */

import { validateContent, type FieldSpec } from "@figaro-protocol/sdk/clauses";
import {
    clauseCatalogFills, entriesWithLoadedSpec,
    getClauseSpec,
    listCatalogSourcedClauses,
    type KnownClause,
} from "@/lib/shared/clauseSpecSource";
import type { CatalogItemMetadata } from "@/lib/registries/memberCatalogMetadata";

/**
 * Validate an item's catalog-sourced clause values against each clause's
 * registered spec. Returns `<spec name>.path: message` strings; empty = valid.
 */
export function validateCatalogClauseValues(item: CatalogItemMetadata): string[] {
    const values = item.clauseValues;
    if (!values) return [];
    const errors: string[] = [];
    // The catalog document names the clause by its key.
    for (const { value: data, spec } of entriesWithLoadedSpec(values)) {
        const result = validateContent(data, spec);
        if (!result.ok) {
            for (const e of result.errors) {
                errors.push(`${spec.clauseId}${e.path.replace(/^\$/, "")}: ${e.message}`);
            }
        }
    }
    return errors;
}

/**
 * The catalog-filled clauses a member's items actually offer:
 * every registered clause with `block.checkout.catalogueFills` that one of the
 * process designs this member has BOUND composes. Two derivations, one direction —
 * the bindings decide the clauses, the clauses decide the fields; the
 * catalog never opens a field no trade of this member's can carry.
 *
 * Empty until a process design is bound, and empty for a member whose bound
 * process designs compose no product-property clause (the member of one mug sees no
 * hazmat class). A bound process design whose process design has not resolved yet
 * contributes nothing rather than everything — absence, read at the edge.
 *
 * `choices` is the live registry projection (`useProcessDesignChoices`); nothing
 * here knows any clause or process design by name.
 */
export function catalogClausesForBindings(
    bindings: readonly { processDesignHash: string }[],
    choices: readonly { processDesignHash: string; clauses: readonly string[] | null }[],
): readonly KnownClause[] {
    const bound = new Set(bindings.map((b) => b.processDesignHash.toLowerCase()));
    const composed = new Set<string>();
    for (const choice of choices) {
        if (!bound.has(choice.processDesignHash.toLowerCase())) continue;
        for (const clauseKey of choice.clauses ?? []) composed.add(clauseKey.toLowerCase());
    }
    if (composed.size === 0) return [];
    return listCatalogSourcedClauses().filter((c) => composed.has(c.clauseKey.toLowerCase()));
}

/**
 * The fields of one clause the CATALOG fills — the clause's own
 * `block.checkout.catalogueFills`, resolved against its registered spec and
 * returned in spec order. Fields the clause assigns to another source (the
 * designer's fills, the buyer's checkout particulars, the member's profile)
 * are not the catalog's to ask for. Empty while the spec is uncached.
 */
export function catalogFieldsOfClause(clauseKey: string): readonly FieldSpec[] {
    const spec = getClauseSpec(clauseKey);
    if (!spec) return [];
    const fills = new Set(clauseCatalogFills(clauseKey));
    return spec.fields.filter((f) => fills.has(f.name));
}
