"use client";

/**
 * ProfileClauseValues — the member-profile authoring section for
 * PROFILE-filled clause values (the member's master data: dimweight's divisor, a
 * declared credential id). The profile-level sibling of the catalog item's
 * clause-values editor (`OnboardingCatalogForm`): one spec-driven group per
 * clause declaring `block.checkout.profileFills`, derived live from the
 * registry, never hardcoded — restricted to each spec's DECLARED
 * profile-filled field subset (`clauseProfileFills`; the rest belong to
 * designer fills or checkout derivation). Optional throughout: a member
 * fills what applies and leaves the rest blank, so a field's checkout
 * `required` never marks it here (`ClauseValuesEditor`'s rule). Scoped by `clauseKeys` to the clauses the
 * member's bound process designs compose — the same derivation the catalog
 * step makes — so a member is asked only what its own process designs read.
 *
 * Testids: `profile-clause-<clauseKey>-<field>[-<option>]`.
 */

import { ClauseValuesEditor, type ClauseValuesMap } from "@/components/members/ClauseValuesEditor";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import {
    clauseProfileFills,
    getClauseSpec,
    listProfileSourcedClauses,
} from "@/lib/shared/clauseSpecSource";

export type ProfileClauseValuesMap = ClauseValuesMap;

/** The fields of one clause the PROFILE fills: the clause's own
 *  `block.checkout.profileFills`, in spec order. Empty while the spec is uncached. */
function profileFieldsOfClause(clauseKey: string) {
    const fills = clauseProfileFills(clauseKey);
    return (getClauseSpec(clauseKey)?.fields ?? []).filter((f) => fills.includes(f.name));
}

export function ProfileClauseValues({
    values,
    onChange,
    clauseKeys,
}: {
    values: ProfileClauseValuesMap;
    onChange: (next: ProfileClauseValuesMap) => void;
    /** The clauses the member's bound process designs compose; only their
     *  profile-filled fields render. Absent = every registered clause. */
    clauseKeys?: readonly string[];
}) {
    // Warm the chain→IPFS spec cache at this surface's boundary; `version`
    // bumps as specs land and re-renders the section (same pattern as the
    // catalog clause-values editor).
    useClauseSpecs();
    const scope = clauseKeys ? new Set(clauseKeys.map((k) => k.toLowerCase())) : null;
    const profileClauses = listProfileSourcedClauses().filter((c) => !scope || scope.has(c.clauseKey.toLowerCase()));
    return (
        <ClauseValuesEditor
            clauses={profileClauses}
            fieldsOf={profileFieldsOfClause}
            values={values}
            onChange={onChange}
            testIdPrefix="profile-clause"
            lead="Standing declarations (optional — master data the process designs you bound read from your profile at checkout)"
        />
    );
}
