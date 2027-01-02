/**
 * witnessValues — the decoded content of a list of attestations, for the
 * audit's clause evidence and the order page's comparison of filings.
 *
 * Each content comes from `resolveHeldWitnessContent`: the copy the holder
 * kept of its own private filing, else the public pin whose address is the
 * event's `contentRef`. Either way the bytes are checked against the
 * fingerprint, and `decodeContentFromSpec` decodes them through the fields
 * the clause's spec declares for the stage. Nothing is stored.
 */
import { decodeContentFromSpec } from "@figaro-protocol/sdk/clauses";
import { resolveHeldWitnessContent, type WitnessPlace } from "@/lib/core/witnessContent";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { getClauseSpec } from "@/lib/shared/clauseSpecSource";

/** The place a decode is kept under: the clause, the stage and the
 *  fingerprint, never the fingerprint alone. The same bytes decode
 *  differently under different field sets, and two clauses can fingerprint
 *  identical bytes. */
export const witnessValuesKey = (place: Pick<WitnessPlace, "clauseId" | "stage" | "contentRef">): string =>
    `${place.clauseId}:${place.stage}:${place.contentRef}`.toLowerCase();

/** The values of each attestation's content by `witnessValuesKey`: null where
 *  the content does not resolve (another party's private filing, withheld or
 *  erased) or its bytes do not decode under the declared fields. */
export async function readWitnessValues(
    holder: WitnessHolder | null | undefined,
    attestations: readonly WitnessPlace[],
): Promise<Map<string, Record<string, unknown> | null>> {
    const values = new Map<string, Record<string, unknown> | null>();
    await Promise.all(attestations.map(async (att) => {
        const key = witnessValuesKey(att);
        if (values.has(key)) return;
        values.set(key, null);
        const spec = getClauseSpec(String(att.clauseId));
        const content = spec ? await resolveHeldWitnessContent(holder, att) : null;
        if (!spec || !content) return;
        try {
            values.set(key, decodeContentFromSpec(spec, content, { stage: att.stage }));
        } catch {
            // Bytes that do not decode under the declared fields stay null.
        }
    }));
    return values;
}
