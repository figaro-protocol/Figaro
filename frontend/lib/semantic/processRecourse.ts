/**
 * Process-recourse resolution.
 *
 * The five layers of recourse behind a trade (see the on-chain-evidence paper) have one part the
 * agreement names: the forum, Layer 4 (arbitration). Layers 1 (chain security),
 * 2 (bonding, with the evidence the Core emits) and 3 (co-seller coordination
 * under atomic resolution) are always on, and Layer 5 (law) stands regardless.
 * The parties' agreement NAMES the forum — the dispute-resolution clause(s) the process design
 * designer composed into the order(s).
 *
 * This reader is OPEN-WORLD: it recognizes a recourse clause by its
 * `block.design.article === "dispute-resolution"`, never by a hardcoded field name or
 * clause id. So ANY decentralized-ADR or applicable-law clause — one registered
 * today, or a `figaro-arbitration-<provider>` registered tomorrow — is
 * read the instant it declares that article. The runtime surface renders each
 * clause generically from its own spec (`describeClause`); a provider's own
 * dispute UI is deep-linked from the clause spec's `block.design.composes.forumUrl`
 * (read via `composesForumUrl`) — the forum is named in the clause spec, not in
 * code, so a never-seen `figaro-arbitration-<provider>` surfaces its own forum.
 */
import type { Order } from "@/lib/core/store";
import type { Agreement } from "@figaro-protocol/sdk";
import { getClauseSpec } from "@/lib/shared/clauseSpecSource";

/** The article every dispute-resolution clause declares. Grouping is `article`'s
 *  job (see the clause model); recourse reads that group, nothing narrower. */
const RECOURSE_ARTICLE = "dispute-resolution";

/** The clause declares the dispute-resolution article in the spec its key
 *  names; false while that spec is not loaded. */
export function isRecourseClause(clauseKey: string): boolean {
    return getClauseSpec(clauseKey)?.hints?.article === RECOURSE_ARTICLE;
}

/** A dispute-resolution clause a process carries — the clause key the
 *  agreement committed, plus its committed data. Surfaced generically (rendered via `describeClause` at the
 *  edge); the reader never interprets the fields itself. */
export interface RecourseClause {
    clauseKey: string;
    data: Record<string, unknown>;
}

/**
 * Derive the dispute-resolution clause(s) a process's orders carry —
 * array-aware, deduped. Reads every order's committed clauses and keeps those
 * whose clause declares the dispute-resolution article. A designer may compose
 * more than one (e.g. a decentralized-ADR clause + an applicable-law clause),
 * so every distinct one is returned in first-seen order. Named `derive`, not
 * `resolve`, to stay clear of FigaroCore's `resolveProcess` resolve call.
 */
export function deriveProcessRecourse(
    orders: readonly Order[],
    agreements: Map<string, Agreement>,
): RecourseClause[] {
    const seen = new Set<string>();
    const out: RecourseClause[] = [];
    for (const order of orders) {
        const agreement = order.checkoutHash ? agreements.get(order.checkoutHash) : undefined;
        if (!agreement) continue;
        for (const clauseEntry of agreement.clauses) {
            if (!isRecourseClause(clauseEntry.clause)) continue;
            const data = ((clauseEntry as { data?: Record<string, unknown> }).data) ?? {};
            const key = `${clauseEntry.clause.toLowerCase()}:${JSON.stringify(data)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ clauseKey: clauseEntry.clause, data });
        }
    }
    return out;
}
