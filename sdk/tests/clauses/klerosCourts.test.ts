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
import { COMMON_COURTS, itHoldsItsCourtList, readKlerosClause, type KlerosClause } from "./klerosCourtPaths.js";

/** The clause against KlerosLiquid, whose root court, the General Court, is court 0. */
const CLAUSE: KlerosClause = {
    specRaw: klerosSpecRaw, courtField: "klerosCourt", jurorsField: "klerosMinJurors",
    named: COMMON_COURTS, root: 0, reader: "kleros-liquid-policy-courts", courtList,
};
const { court, chains, presentOn } = readKlerosClause(CLAUSE);

describe("figaro-arbitration-kleros — Kleros's published court list", () => {
    itHoldsItsCourtList(CLAUSE);

    it("on Ethereum mainnet, each court value names exactly one Kleros court", () => {
        expect(presentOn(1)).toEqual(court.values);
    });

    it("on Ethereum Sepolia, only the General Court of the four exists", () => {
        expect(presentOn(11155111)).toEqual(["general"]);
    });

    it("the forum link is Kleros's Dispute Resolver, which serves every chain in the list", () => {
        expect(klerosSpecRaw.block.design.composes.forumUrl).toBe(courtList.forum.url);
        for (const c of chains) expect(courtList.forum.chainIds).toContain(c.chainId);
    });
});
