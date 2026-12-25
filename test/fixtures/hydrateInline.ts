/**
 * A hydrated process design from the inline shape a test writes
 * (`agreements[].clauses` keyed by clause key, `agreements[].follows` the ids
 * of the entries it follows): each inline clause set becomes a registered
 * agreement keyed by its lower-cased hash, and its entry carries `follows`.
 *
 * The one copy for the website's tests and the SDK's tests. It imports
 * nothing: each suite hands in its own `agreementHashOf` (the site runs the
 * SDK's built output, the SDK's tests its source).
 *
 * It refuses what the production composer refuses
 * (`composeAuthoredAgreement`): an agreement of no clause hashes to
 * bytes32(0), which the list of keys' `register` refuses, so no test builds a
 * design that could not be registered.
 */
type Key = `0x${string}`;
type ClauseSet = Record<Key, Record<string, unknown>>;

export interface InlineDesign {
    agreements: { id: string; clauses: ClauseSet; follows?: string[] }[];
}

export function hydrateInlineWith(agreementHashOf: (agreement: { clauses: ClauseSet }) => Key) {
    return function hydrateInline<D extends InlineDesign>(authored: D) {
        const agreements: Record<Key, { clauses: ClauseSet }> = {};
        const entries = authored.agreements.map((entry) => {
            const clauses = { ...entry.clauses };
            if (Object.keys(clauses).length === 0) {
                throw new Error(`${entry.id}: composes no clause — its key would be bytes32(0), which the list of keys (agreement kind) refuses`);
            }
            const agreementHash = agreementHashOf({ clauses });
            agreements[agreementHash.toLowerCase() as Key] = { clauses };
            return { id: entry.id, agreementHash, clauses: {}, follows: [...(entry.follows ?? [])] };
        });
        const { agreements: _inline, ...rest } = authored;
        return { processDesign: { ...rest, agreements: entries } as Omit<D, "agreements"> & { agreements: typeof entries }, agreements };
    };
}
