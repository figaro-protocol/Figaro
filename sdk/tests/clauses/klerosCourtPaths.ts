/**
 * A Kleros court list as a capture holds it (`test/fixtures/kleros-courts.json`
 * for KlerosLiquid, `sdk/tests/fixtures/kleros-core-courts.json` for
 * KlerosCore), and the courts a list of policy names finds in it. The tests
 * of the two Kleros clauses read the captures through this one helper.
 */

export interface Court { id: number; parent: number; name: string; policy: string }
export interface Chain { chain: string; chainId: number; minJurorsDefault: number; courts: Court[] }

/** The court numbers whose names, read from `root` down, are `path` on one
 *  chain: the root is named alone, any other court by the names of the courts
 *  above it below the root, then its own. A court whose parents do not lead to
 *  the root has no path. */
export function courtsNamed(chain: Chain, path: readonly string[], root: number): number[] {
    const byId = new Map(chain.courts.map((c) => [c.id, c]));
    const pathOf = (court: Court): string[] | null => {
        if (court.id === root) return [court.name];
        const names: string[] = [];
        for (let c: Court | undefined = court, steps = 0; c?.id !== root; c = byId.get(c.parent), steps++) {
            if (!c || steps > chain.courts.length) return null;
            names.unshift(c.name);
        }
        return names;
    };
    return chain.courts.filter((c) => JSON.stringify(pathOf(c)) === JSON.stringify(path)).map((c) => c.id);
}
