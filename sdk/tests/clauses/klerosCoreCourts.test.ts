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
import coreSpecRaw from "../../../clauses/figaro-arbitration-kleros-core.json" with { type: "json" };
import liquidSpecRaw from "../../../clauses/figaro-arbitration-kleros.json" with { type: "json" };
import courtList from "../fixtures/kleros-core-courts.json" with { type: "json" };
import { itHoldsItsCourtList, readKlerosClause, type KlerosClause } from "./klerosCourtPaths.js";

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

/** The clause against KlerosCore, whose root court, the General Court, is
 *  court 1; court 0 is the forking court, which KlerosCore never gives a dispute. */
const CLAUSE: KlerosClause = {
    specRaw: coreSpecRaw, courtField: "klerosCoreCourt", jurorsField: "klerosCoreMinJurors",
    named: NAMED, root: 1, reader: "kleros-core-policy-courts", courtList,
};
const { court, chains, chain, courtsNamed } = readKlerosClause(CLAUSE);

describe("figaro-arbitration-kleros-core — Kleros's published KlerosCore court list", () => {
    itHoldsItsCourtList(CLAUSE);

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

    it("the forking court, court 0, carries no policy name and is no value's court", () => {
        for (const c of chains) {
            const forking = c.courts.find((k) => k.id === 0)!;
            expect(forking).toEqual({ id: 0, parent: 0, name: "", policy: "" });
            expect(c.courts.find((k) => k.id === 1)).toMatchObject({ parent: 0, name: "General Court" });
            for (const path of Object.values(NAMED)) expect(courtsNamed(c, path)).not.toContain(0);
        }
    });

    it("the forum link is the Court interface Kleros serves for KlerosCore, and not the KlerosLiquid clause's Dispute Resolver", () => {
        expect(coreSpecRaw.block.design.composes.forumUrl).toBe(courtList.forum.url);
        expect(coreSpecRaw.block.design.composes.forumUrl).not.toBe(liquidSpecRaw.block.design.composes.forumUrl);
    });
});
