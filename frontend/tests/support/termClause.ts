/**
 * A made-up clause with one committed string field, `term`, pinned under
 * `clauseId`, and the `block` a made-up clause carries. A clause's key is the
 * hash of its whole spec less `block`, so `termClause` takes every other
 * member a test's clause has and adds none of its own.
 *
 *     import { clauseBlock, termClause } from "../support/termClause";
 */
import { pinSpec } from "../lib/primeClauseSpecs";

/** The `block` of a clause under `article`: nested under nothing, composing
 *  nothing, with no interaction. `fills` names the fields a designer fills. */
export const clauseBlock = (article: string, scope: "process-design" | "agreement" = "agreement", fills: string[] = []) => ({
    design: { article, scope, nestsUnder: null, fills, composes: null },
    checkout: { catalogueFills: [], profileFills: [] },
    runtime: { interaction: null },
});

export function termClause(spec: { clauseId: string; title: string; description: string; stages?: Record<string, unknown>; block?: Record<string, unknown> }) {
    return pinSpec({ version: 1, fields: [{ name: "term", type: "string", required: true }], ...spec });
}
