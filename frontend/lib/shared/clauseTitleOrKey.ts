import { getClauseSpec } from "@/lib/shared/clauseSpecSource";
import { shortHash } from "@/lib/shared/formatHex";

/** The words a surface shows for a clause: its spec's title, or the first ten
 *  characters of its key while the spec is not loaded. */
export function clauseTitleOrKey(clauseKey: string): string {
    return getClauseSpec(clauseKey)?.title ?? shortHash(clauseKey);
}
