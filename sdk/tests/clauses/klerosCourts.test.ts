/**
 * The clause `figaro-arbitration-kleros` against Kleros's court list on each
 * chain the stack deploys to (`test/fixtures/kleros-courts.json`, read from
 * the KlerosLiquid arbitrator and its PolicyRegistry; the fixture's `holds`
 * and `sources` say how). A court value names a Kleros court by its policy
 * name, never by a court number, so the clause stays the same on every chain
 * and the number is read on the chain where a dispute is raised.
 *
 * What this test holds: the clause against the capture. The fixture is a
 * one-time read of the chains, and nothing in the repository refreshes it,
 * so a court Kleros adds, renames or renumbers after the capture is not seen
 * here until the fixture is read again by hand.
 */
import { describe, expect, it } from "vitest";
import klerosSpecRaw from "../../../clauses/figaro-arbitration-kleros.json" with { type: "json" };
import courtList from "../../../test/fixtures/kleros-courts.json" with { type: "json" };
import { itHoldsItsCourtList, readKlerosClause, type KlerosClause } from "./klerosCourtPaths.js";

/** Each court value, as the clause's field description names it: the court's
 *  policy name, after the names of the courts above it (the General Court, the
 *  root, is named alone). */
const NAMED: Record<string, readonly string[]> = {
    general: ["General Court"],
    "blockchain-nontechnical": ["Blockchain", "Non-Technical"],
    "blockchain-technical": ["Blockchain", "Technical"],
    "english-language": ["English Language"],
};

/** The clause against KlerosLiquid, whose root court, the General Court, is court 0. */
const CLAUSE: KlerosClause = {
    specRaw: klerosSpecRaw, courtField: "klerosCourt", jurorsField: "klerosMinJurors",
    named: NAMED, root: 0, reader: "kleros-liquid-policy-courts", courtList,
};
const { court, chains, chain, courtsNamed } = readKlerosClause(CLAUSE);

describe("figaro-arbitration-kleros — Kleros's published court list", () => {
    itHoldsItsCourtList(CLAUSE);

    it("on Ethereum mainnet, each court value names exactly one Kleros court", () => {
        const mainnet = chain(1);
        for (const path of Object.values(NAMED)) expect(courtsNamed(mainnet, path)).toHaveLength(1);
    });

    it("on Ethereum Sepolia, only the General Court of the four exists", () => {
        const sepolia = chain(11155111);
        const present = court.values.filter((value) => courtsNamed(sepolia, NAMED[value]!).length === 1);
        expect(present).toEqual(["general"]);
    });

    it("the forum link is Kleros's Dispute Resolver, which serves every chain in the list", () => {
        expect(klerosSpecRaw.block.design.composes.forumUrl).toBe(courtList.forum.url);
        for (const c of chains) expect(courtList.forum.chainIds).toContain(c.chainId);
    });
});
