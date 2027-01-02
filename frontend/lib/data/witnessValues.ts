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
import { ABSENT, present, readNetworkDocument, type NetworkRead } from "@/lib/shared/networkRead";

/** The place a decode is kept under: the order, the clause, the stage and the
 *  fingerprint, never the fingerprint alone. The same bytes decode
 *  differently under different field sets, two clauses can fingerprint
 *  identical bytes, and the holder keeps its copy by order, so one order's
 *  read is no answer for another's. */
export const witnessValuesKey = (place: WitnessPlace): string =>
    `${place.orderHash}:${place.clauseId}:${place.stage}:${place.contentRef}`.toLowerCase();

/** The read of one attestation's values: absent where the content does not
 *  resolve (another party's private filing, withheld or erased) or its bytes
 *  do not decode under the declared fields; failed where no gateway answered
 *  for it, which a reader says and reads again (`useContentRetry`). */
export type WitnessValuesRead = NetworkRead<Record<string, unknown>>;

/** The read of each attestation's values, by `witnessValuesKey`. */
export async function readWitnessValues(
    holder: WitnessHolder | null | undefined,
    attestations: readonly WitnessPlace[],
): Promise<Map<string, WitnessValuesRead>> {
    const reads = new Map<string, WitnessValuesRead>();
    await Promise.all(attestations.map(async (att) => {
        const key = witnessValuesKey(att);
        if (reads.has(key)) return;
        reads.set(key, ABSENT);
        const spec = getClauseSpec(String(att.clauseId));
        if (!spec) return;
        const read = await readNetworkDocument("readWitnessValues", () => resolveHeldWitnessContent(holder, att));
        if (read.status !== "present") {
            reads.set(key, read);
            return;
        }
        try {
            reads.set(key, present(decodeContentFromSpec(spec, read.value, { stage: att.stage })));
        } catch {
            // Bytes that do not decode under the declared fields stay absent.
        }
    }));
    return reads;
}
