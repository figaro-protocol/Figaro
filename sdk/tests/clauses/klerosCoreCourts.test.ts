/**
 * The clause `figaro-arbitration-kleros-core` against Kleros's KlerosCore
 * court list on each chain Kleros deploys KlerosCore to
 * (`sdk/tests/fixtures/kleros-core-courts.json`, read from the KlerosCore
 * arbitrator and its PolicyRegistry; the fixture's `holds` and `sources` say
 * how). A court value names a KlerosCore court by its policy name, never by a
 * court number, so the clause stays the same on every chain and the number is
 * read on the chain where a dispute is raised.
 *
 * What this test holds: the clause against the capture. The fixture is a
 * one-time read of the chains, and nothing in the repository refreshes it,
 * so a court Kleros adds, renames or renumbers after the capture is not seen
 * here until the fixture is read again by hand.
 */
import { describe, expect, it } from "vitest";
import { parseClauseSpec, type EnumFieldSpec, type IntegerFieldSpec } from "../../src/clauses/spec.js";
import coreSpecRaw from "../../../clauses/figaro-arbitration-kleros-core.json" with { type: "json" };
import liquidSpecRaw from "../../../clauses/figaro-arbitration-kleros.json" with { type: "json" };
import courtList from "../fixtures/kleros-core-courts.json" with { type: "json" };
import { courtsNamed as courtsNamedFrom, type Chain } from "./klerosCourtPaths.js";

/** KlerosCore's root court, the General Court, is court 1; court 0 is the
 *  forking court, which KlerosCore never gives a dispute. */
const courtsNamed = (chain: Chain, path: readonly string[]) => courtsNamedFrom(chain, path, 1);

/** Each court value, as the clause's field description names it: the court's
 *  policy name, after the names of the courts above it (the General Court,
 *  the root, is named alone). */
const NAMED: Record<string, readonly string[]> = {
    general: ["General Court"],
    commerce: ["Commerce Court"],
    "agentic-commerce": ["Commerce Court", "Agentic Commerce Court"],
    "english-language": ["English Language"],
    "blockchain-nontechnical": ["Blockchain", "Non-Technical"],
    "blockchain-technical": ["Blockchain", "Technical"],
};

const parsed = parseClauseSpec(coreSpecRaw);
if (!parsed.ok) throw new Error("figaro-arbitration-kleros-core does not parse");
const spec = parsed.spec;
const court = spec.fields.find((f) => f.name === "klerosCoreCourt") as EnumFieldSpec;
const jurors = spec.fields.find((f) => f.name === "klerosCoreMinJurors") as IntegerFieldSpec;
const chains = courtList.chains as Chain[];
const chain = (chainId: number) => chains.find((c) => c.chainId === chainId)!;

describe("figaro-arbitration-kleros-core — Kleros's published KlerosCore court list", () => {
    it("names every court value, and only those, by its Kleros policy name in the field's description", () => {
        expect([...court.values].sort()).toEqual(Object.keys(NAMED).sort());
        for (const [value, path] of Object.entries(NAMED)) {
            const leaf = `"${path[path.length - 1]}"`;
            const named = path.length === 1 ? `${value} = ${leaf}` : `${value} = ${leaf} under "${path[0]}"`;
            expect(court.description).toContain(named);
        }
    });

    it("on Arbitrum One, each court value names exactly one KlerosCore court, the Agentic Commerce Court among them as court 34", () => {
        const one = chain(42161);
        for (const path of Object.values(NAMED)) expect(courtsNamed(one, path)).toHaveLength(1);
        expect(courtsNamed(one, NAMED["agentic-commerce"]!)).toEqual([34]);
        expect(courtsNamed(one, NAMED.general!)).toEqual([1]);
    });

    it("on Arbitrum Sepolia, the two Blockchain courts are absent and the other four exist", () => {
        const sepolia = chain(421614);
        const present = court.values.filter((value) => courtsNamed(sepolia, NAMED[value]!).length === 1);
        expect(present).toEqual(["general", "commerce", "agentic-commerce", "english-language"]);
    });

    it("a court value's position is not its court number on every chain, so the clause pins no number", () => {
        const mismatched = chains.some((c) =>
            court.values.some((value, position) => courtsNamed(c, NAMED[value]!)[0] !== position),
        );
        expect(mismatched).toBe(true);
    });

    it("the forking court, court 0, carries no policy name and is no value's court", () => {
        for (const c of chains) {
            const forking = c.courts.find((k) => k.id === 0)!;
            expect(forking).toEqual({ id: 0, parent: 0, name: "", policy: "" });
            expect(c.courts.find((k) => k.id === 1)).toMatchObject({ parent: 0, name: "General Court" });
            for (const path of Object.values(NAMED)) expect(courtsNamed(c, path)).not.toContain(0);
        }
    });

    it("the juror bound lies in what the arbitrator reads, and the default is the arbitrator's own", () => {
        // KlerosCore reads a minimum juror count of 0 as DEFAULT_NB_OF_JURORS, so 0 cannot mean 0.
        expect(jurors.min).toBeGreaterThanOrEqual(1);
        for (const c of chains) expect(jurors.default).toBe(c.minJurorsDefault);
    });

    it("the checkout hint names each court as the field's description does, and each chain's arbitrator and PolicyRegistry as Kleros publishes them", () => {
        const hint = coreSpecRaw.block.checkout.heldValues.klerosCoreCourt;
        expect(hint.reader).toBe("kleros-core-policy-courts");
        expect(hint.values).toEqual(NAMED);
        const contracts = hint.contracts as Record<string, { arbitrator: string; policyRegistry: string }>;
        expect(Object.keys(contracts).map(Number).sort()).toEqual(chains.map((c) => c.chainId).sort());
        for (const c of courtList.chains) {
            expect(contracts[String(c.chainId)]!.arbitrator.toLowerCase()).toBe(c.arbitrator.toLowerCase());
            expect(contracts[String(c.chainId)]!.policyRegistry.toLowerCase()).toBe(c.policyRegistry.toLowerCase());
        }
    });

    it("the forum link is the Court interface Kleros serves for KlerosCore, and not the KlerosLiquid clause's Dispute Resolver", () => {
        expect(coreSpecRaw.block.design.composes.forumUrl).toBe(courtList.forum.url);
        expect(coreSpecRaw.block.design.composes.forumUrl).not.toBe(liquidSpecRaw.block.design.composes.forumUrl);
    });
});
