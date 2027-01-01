/**
 * A Kleros court list as a capture holds it (`test/fixtures/kleros-courts.json`
 * for KlerosLiquid, `sdk/tests/fixtures/kleros-core-courts.json` for
 * KlerosCore), the courts a list of policy names finds in it, and the cases
 * that hold for either clause against its capture. The tests of the two
 * Kleros clauses read the captures through this one file.
 */
import { expect, it } from "vitest";
import type { EnumFieldSpec, IntegerFieldSpec } from "../../src/clauses/spec.js";
import { parsedSpec } from "../specFixtures.js";

export interface Court { id: number; parent: number; name: string; policy: string }
export interface Chain { chain: string; chainId: number; minJurorsDefault: number; courts: Court[] }

// The walk from a court to the root is written here a second time on purpose.
// `readPolicyCourts` (`sdk/src/heldValues.ts`) walks a live arbitrator, and
// these cases hold a clause's court names against a capture: read through that
// function, a fault in its walk would be in the expected answer too.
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

/** The courts both clauses name, each by its Kleros policy name after the names
 *  of the courts above it (the General Court, the root, is named alone). */
export const COMMON_COURTS: Record<string, readonly string[]> = {
    general: ["General Court"],
    "blockchain-nontechnical": ["Blockchain", "Non-Technical"],
    "blockchain-technical": ["Blockchain", "Technical"],
    "english-language": ["English Language"],
};

/** One Kleros clause and the capture it is held against. */
export interface KlerosClause {
    /** The clause's spec file, as imported. */
    specRaw: { block: { checkout: { heldValues: Record<string, { reader: string; values: unknown; contracts: unknown }> } } };
    /** The enum field that names a court, and the integer field that bounds the jurors. */
    courtField: string;
    jurorsField: string;
    /** Each court value, as the clause's field description names it: the
     *  court's policy name, after the names of the courts above it (the
     *  General Court, the root, is named alone). */
    named: Record<string, readonly string[]>;
    /** The arbitrator's root court, the General Court. */
    root: number;
    /** The held-values reader the checkout hint names. */
    reader: string;
    courtList: { chains: Array<Chain & { arbitrator: string; policyRegistry: string }> };
}

/** The clause parsed, its two fields, and the capture's chains. */
export function readKlerosClause(clause: KlerosClause) {
    const { fields } = parsedSpec(clause.specRaw);
    const chains: Chain[] = clause.courtList.chains;
    const court = fields.find((f) => f.name === clause.courtField) as EnumFieldSpec;
    return {
        court,
        jurors: fields.find((f) => f.name === clause.jurorsField) as IntegerFieldSpec,
        chains,
        chain: (chainId: number) => chains.find((c) => c.chainId === chainId)!,
        /** The court values that name exactly one court on chain `chainId`. */
        presentOn: (chainId: number) => court.values.filter((value) =>
            courtsNamed(chains.find((c) => c.chainId === chainId)!, clause.named[value]!, clause.root).length === 1),
        courtsNamed: (chain: Chain, path: readonly string[]) => courtsNamed(chain, path, clause.root),
    };
}

/** The cases that hold for either Kleros clause: call inside its `describe`. */
export function itHoldsItsCourtList(clause: KlerosClause): void {
    const { court, jurors, chains, courtsNamed: named } = readKlerosClause(clause);

    it("names every court value, and only those, by its Kleros policy name in the field's description", () => {
        expect([...court.values].sort()).toEqual(Object.keys(clause.named).sort());
        for (const [value, path] of Object.entries(clause.named)) {
            const leaf = `"${path[path.length - 1]}"`;
            const text = path.length === 1 ? `${value} = ${leaf}` : `${value} = ${leaf} under "${path[0]}"`;
            expect(court.description).toContain(text);
        }
        expect(court.description).not.toMatch(/position-as-index/);
    });

    it("a court value's position is not its court number on every chain, so the clause pins no number", () => {
        const mismatched = chains.some((c) =>
            court.values.some((value, position) => named(c, clause.named[value]!)[0] !== position),
        );
        expect(mismatched).toBe(true);
    });

    it("the juror bound lies in what the arbitrator reads, and the default is the arbitrator's own", () => {
        // The arbitrator reads a minimum juror count of 0 as its own default
        // (KlerosLiquid's MIN_JURORS, KlerosCore's DEFAULT_NB_OF_JURORS), so 0 cannot mean 0.
        expect(jurors.min).toBeGreaterThanOrEqual(1);
        for (const c of chains) expect(jurors.default).toBe(c.minJurorsDefault);
    });

    it("the checkout hint names each court as the field's description does, and each chain's arbitrator and PolicyRegistry as Kleros publishes them", () => {
        const hint = clause.specRaw.block.checkout.heldValues[clause.courtField]!;
        expect(hint.reader).toBe(clause.reader);
        expect(hint.values).toEqual(clause.named);
        const contracts = hint.contracts as Record<string, { arbitrator: string; policyRegistry: string }>;
        expect(Object.keys(contracts).map(Number).sort()).toEqual(chains.map((c) => c.chainId).sort());
        for (const c of clause.courtList.chains) {
            expect(contracts[String(c.chainId)]!.arbitrator.toLowerCase()).toBe(c.arbitrator.toLowerCase());
            expect(contracts[String(c.chainId)]!.policyRegistry.toLowerCase()).toBe(c.policyRegistry.toLowerCase());
        }
    });
}
