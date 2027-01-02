import { describe, it, expect } from "vitest";
import { agreementHashOf, canonicalContentHash, canonicalize, computeClauseKey, processDesignHashOf } from "@figaro-protocol/sdk";
import { keccak256, stringToBytes } from "viem";
import {
    parseExplorerQuery, serializeExplorerQuery, selectRows, registrationCount, facetValues, explorerBreadcrumb,
    anchorForFamily, verifyStoredDocument, STORED_DOCUMENT_NOTE,
    type ExplorerRow,
} from "@/lib/registries/explorer";

const row = (over: Partial<ExplorerRow>): ExplorerRow => ({
    family: "clauses", key: "k", name: "n", id: "i", article: "", registeredBy: "0xA",
    blockNumber: 1n, stakeWithdrawn: false, clauses: [],
    contentURI: "", anchoredHash: "", text: "", ...over,
});

const ROWS: ExplorerRow[] = [
    row({ key: "c1", id: "figaro-cargo", name: "Cargo", article: "logistics", registeredBy: "0xDAO", blockNumber: 10n, text: "figaro-cargo Cargo logistics 0xDAO" }),
    row({ key: "c2", id: "figaro-schedule", name: "Schedule", article: "coordination", registeredBy: "0xFounder", blockNumber: 30n, text: "figaro-schedule Schedule coordination 0xFounder" }),
    row({ key: "c3", id: "figaro-old", name: "Old", article: "coordination", registeredBy: "0xFounder", blockNumber: 5n, stakeWithdrawn: true, text: "figaro-old Old coordination" }),
    row({ family: "process-designs", key: "a1", id: "process-design-1", name: "Equipment hire", registeredBy: "0xFounder", blockNumber: 40n, clauses: ["figaro-commerce", "figaro-utility-token"], text: "process-design-1 Equipment hire figaro-commerce figaro-utility-token" }),
    row({ family: "process-designs", key: "a2", id: "process-design-2", name: "Point of sale", registeredBy: "0xDAO", blockNumber: 20n, clauses: ["figaro-commerce", "figaro-geolocation"], text: "process-design-2 Point of sale figaro-commerce figaro-geolocation" }),
    // Name order (Appliance loan, Equipment hire, Point of sale) differs from
    // block order (40, 20, 10), so a sort that ignores `name` cannot pass.
    row({ family: "process-designs", key: "a3", id: "process-design-3", name: "Appliance loan", registeredBy: "0xDAO", blockNumber: 10n, clauses: ["figaro-utility-token"], text: "process-design-3 Appliance loan figaro-utility-token" }),
    row({ family: "agreements", key: "g1", id: "0xagreement1", name: "Hire terms", registeredBy: "0xFounder", blockNumber: 15n, clauses: ["figaro-commerce"], text: "0xagreement1 Hire terms figaro-commerce" }),
    row({ family: "agreements", key: "g2", id: "0xagreement2", name: "Old hire terms", registeredBy: "0xFounder", blockNumber: 3n, stakeWithdrawn: true, clauses: ["figaro-commerce"], text: "0xagreement2 Old hire terms figaro-commerce" }),
    row({ family: "members", key: "m1", id: "0xfounder", name: "Figaro founder", registeredBy: "0xFounder", blockNumber: 50n, text: "0xfounder Figaro founder" }),
];

describe("parseExplorerQuery / serializeExplorerQuery", () => {
    it("defaults to live clauses sorted by article, and tolerates junk", () => {
        const s = parseExplorerQuery(new URLSearchParams("family=bogus&sort=popularity&stake=nope"));
        expect(s).toEqual({ family: "clauses", q: "", sort: "article", article: "", registeredBy: "", stake: "live", clause: "" });
    });
    it("round-trips a facet state and omits defaults", () => {
        const s = parseExplorerQuery(new URLSearchParams("family=process-designs&clause=figaro-commerce&sort=name"));
        expect(s.family).toBe("process-designs");
        expect(s.clause).toBe("figaro-commerce");
        expect(serializeExplorerQuery(s)).toBe("family=process-designs&sort=name&clause=figaro-commerce");
        expect(serializeExplorerQuery(parseExplorerQuery({}))).toBe("family=clauses");
    });
});

describe("selectRows", () => {
    it("filters by family and hides withdrawn stakes by default (K4 de-surfacing)", () => {
        const out = selectRows(ROWS, parseExplorerQuery({ family: "clauses" }));
        expect(out.map((r) => r.id)).toEqual(["figaro-schedule", "figaro-cargo"]); // article asc: coordination, logistics
    });
    it("shows withdrawn only when asked", () => {
        expect(selectRows(ROWS, parseExplorerQuery({ family: "clauses", stake: "withdrawn" })).map((r) => r.id)).toEqual(["figaro-old"]);
        expect(selectRows(ROWS, parseExplorerQuery({ family: "clauses", stake: "all" })).length).toBe(3);
    });
    it("the count line's total is the stake view's own set, so a selection is never larger than it", () => {
        expect(registrationCount(ROWS.filter((r) => r.family === "clauses"), "live")).toBe(2);
        expect(registrationCount(ROWS.filter((r) => r.family === "clauses"), "withdrawn")).toBe(1);
        expect(registrationCount(ROWS.filter((r) => r.family === "clauses"), "all")).toBe(3);
        expect(registrationCount(ROWS.filter((r) => r.family === "agreements"), "all")).toBe(2);
        for (const stake of ["live", "withdrawn", "all"] as const) {
            const state = parseExplorerQuery({ family: "clauses", stake });
            expect(selectRows(ROWS, state).length).toBe(registrationCount(ROWS.filter((r) => r.family === "clauses"), stake));
            // A facet narrows the selection and leaves the total.
            expect(selectRows(ROWS, { ...state, article: "coordination" }).length).toBeLessThanOrEqual(registrationCount(ROWS.filter((r) => r.family === "clauses"), stake));
        }
    });
    it("facets: article, registeredBy (case-insensitive), composing clause, and free text", () => {
        expect(selectRows(ROWS, parseExplorerQuery({ family: "clauses", article: "logistics" })).map((r) => r.id)).toEqual(["figaro-cargo"]);
        expect(selectRows(ROWS, parseExplorerQuery({ family: "process-designs", registeredBy: "0xfounder" })).map((r) => r.id)).toEqual(["process-design-1"]);
        expect(selectRows(ROWS, parseExplorerQuery({ family: "agreements", clause: "figaro-commerce" })).map((r) => r.id)).toEqual(["0xagreement1"]);
        expect(selectRows(ROWS, parseExplorerQuery({ family: "process-designs", clause: "figaro-geolocation" })).map((r) => r.id)).toEqual(["process-design-2"]);
        // A clause key in a link, in any letter case.
        expect(selectRows(ROWS, parseExplorerQuery({ family: "process-designs", clause: "FIGARO-GEOLOCATION" })).map((r) => r.id)).toEqual(["process-design-2"]);
        expect(selectRows(ROWS, parseExplorerQuery({ family: "process-designs", q: "SALE" })).map((r) => r.id)).toEqual(["process-design-2"]);
    });
    it("sorts: block most-recent first, name, registeredBy", () => {
        expect(selectRows(ROWS, parseExplorerQuery({ family: "process-designs" })).map((r) => r.id)).toEqual(["process-design-1", "process-design-2", "process-design-3"]);
        expect(selectRows(ROWS, parseExplorerQuery({ family: "process-designs", sort: "name" })).map((r) => r.id)).toEqual(["process-design-3", "process-design-1", "process-design-2"]);
        expect(selectRows(ROWS, parseExplorerQuery({ family: "clauses", sort: "registeredBy", stake: "all" })).map((r) => r.registeredBy)).toEqual(["0xDAO", "0xFounder", "0xFounder"]);
    });
    it("an agreements row is listed live, and its withdrawn twin only when asked", () => {
        expect(selectRows(ROWS, parseExplorerQuery({ family: "agreements" })).map((r) => r.id)).toEqual(["0xagreement1"]);
        expect(selectRows(ROWS, parseExplorerQuery({ family: "agreements", stake: "withdrawn" })).map((r) => r.id)).toEqual(["0xagreement2"]);
    });
    it("lists every registered member — no seller-only gate", () => {
        expect(selectRows(ROWS, parseExplorerQuery({ family: "members" })).map((r) => r.name)).toEqual(["Figaro founder"]);
    });
});

describe("facetValues + explorerBreadcrumb", () => {
    it("derives facet values from the rows, never a fixed list", () => {
        expect(facetValues(ROWS, "clauses", "article")).toEqual(["coordination", "logistics"]);
        expect(facetValues(ROWS, "process-designs", "registeredBy")).toEqual(["0xdao", "0xfounder"]);
    });
    it("builds the deep-link trail from the active facet", () => {
        expect(explorerBreadcrumb(parseExplorerQuery({ family: "clauses", article: "logistics" })).map((b) => b.label))
            .toEqual(["Terms", "Registries", "Clauses", "logistics"]);
        expect(explorerBreadcrumb(parseExplorerQuery({ family: "members" })).map((b) => b.label))
            .toEqual(["Terms", "Registries", "Members"]);
    });
});

describe("the document as stored — the reader re-derives the anchor themselves", () => {
    // A clause's key is the hash of its canonical spec without `block`
    // (`computeClauseKey`); a process design's anchor covers its composition
    // slice alone. Both fixtures are hashed with the SAME
    // functions the loaders use, so the test cannot drift from the chain's
    // arithmetic by restating it.
    const SPEC = {
        clauseId: "figaro-applicable-law",
        version: 1,
        title: "Applicable law",
        description: "The law that governs the agreement.",
        fields: [{ name: "jurisdiction", type: "string", required: true }],
    };
    const COMMERCE = `0x${"c1".repeat(32)}` as const;
    const AGREEMENT = { name: "Equipment hire · agreement-0", clauses: { [COMMERCE]: {} } };
    const AGREEMENT_HASH = agreementHashOf(AGREEMENT);
    const PROCESS_DESIGN = {
        name: "Equipment hire",
        summary: "The designer's own words — deliberately outside the anchor.",
        agreements: [{ id: "agreement-0", agreementHash: AGREEMENT_HASH, clauses: {} }],
    };

    it("names the anchor each family carries, and none for members", () => {
        expect(anchorForFamily("clauses")).toBe("content-hash");
        expect(anchorForFamily("agreements")).toBe("agreement-hash");
        expect(anchorForFamily("process-designs")).toBe("process-design-hash");
        expect(anchorForFamily("members")).toBeNull();
    });

    it("every anchor has the one-line note that says what it covers", () => {
        expect(STORED_DOCUMENT_NOTE["content-hash"]).toMatch(/keccak256/);
        expect(STORED_DOCUMENT_NOTE["content-hash"]).toMatch(/without its block/i);
        expect(STORED_DOCUMENT_NOTE["agreement-hash"]).toMatch(/merkle root/);
        expect(STORED_DOCUMENT_NOTE["process-design-hash"]).toMatch(/merkle root/);
    });

    it("a clause's served canonical bytes reproduce its clause key", () => {
        const anchored = computeClauseKey(SPEC);
        const v = verifyStoredDocument(canonicalize(SPEC), anchored, "content-hash");
        expect(v.matches).toBe(true);
        expect(v.recomputed).toBe(anchored);
        expect(v.anchor).toBe("content-hash");
        // Bytes or their exact text — one verdict.
        expect(verifyStoredDocument(stringToBytes(canonicalize(SPEC)), anchored, "content-hash").matches).toBe(true);
    });

    it("the check is on the spec without its block: a reformatted document, or another block, is the same clause", () => {
        const anchored = computeClauseKey(SPEC);
        const reordered = JSON.stringify(
            { version: 1, title: "Applicable law", fields: SPEC.fields, description: SPEC.description, clauseId: SPEC.clauseId },
            null,
            4,
        );
        const v = verifyStoredDocument(reordered, anchored, "content-hash");
        expect(v.matches).toBe(true);
        expect(v.recomputed).toBe(anchored);
        const restyled = canonicalize({ ...SPEC, block: { design: { article: "resolution" } } });
        expect(verifyStoredDocument(restyled, anchored, "content-hash").matches).toBe(true);
        expect(keccak256(stringToBytes(restyled))).not.toBe(anchored);
    });

    it("a drifted pin does NOT match, and says what it hashed to", () => {
        const anchored = computeClauseKey(SPEC);
        const drifted = canonicalize({ ...SPEC, title: "Applicable law (edited)" });
        const v = verifyStoredDocument(drifted, anchored, "content-hash");
        expect(v.matches).toBe(false);
        expect(v.recomputed).not.toBeNull();
        expect(v.recomputed).not.toBe(anchored);
    });

    it("bytes that will not parse recompute NOTHING — absence, never a false verdict", () => {
        const v = verifyStoredDocument("not json at all", canonicalContentHash(SPEC), "content-hash");
        expect(v.recomputed).toBeNull();
        expect(v.matches).toBe(false);
    });

    it("a process design's served bytes reproduce the registry's processDesignHash", () => {
        const anchored = processDesignHashOf(PROCESS_DESIGN as Parameters<typeof processDesignHashOf>[0]);
        const v = verifyStoredDocument(JSON.stringify(PROCESS_DESIGN), anchored, "process-design-hash");
        expect(v.matches).toBe(true);
        expect(v.anchor).toBe("process-design-hash");
    });

    it("a process design's editorial wording is OUTSIDE its anchor — reword it and the hash holds", () => {
        const anchored = processDesignHashOf(PROCESS_DESIGN as Parameters<typeof processDesignHashOf>[0]);
        const reworded = JSON.stringify({ ...PROCESS_DESIGN, name: "Kit hire", summary: "Different words entirely." });
        expect(verifyStoredDocument(reworded, anchored, "process-design-hash").matches).toBe(true);
        // Changing the COMPOSITION does break it — the anchor is the terms.
        const retermed = JSON.stringify({ ...PROCESS_DESIGN, agreements: [{ id: "agreement-0", agreementHash: `0x${"a2".repeat(32)}`, clauses: {} }] });
        expect(verifyStoredDocument(retermed, anchored, "process-design-hash").matches).toBe(false);
    });

    it("an agreement's served document reproduces its key; its name is outside the key", () => {
        const v = verifyStoredDocument(JSON.stringify(AGREEMENT, null, 2), AGREEMENT_HASH, "agreement-hash");
        expect(v.matches).toBe(true);
        expect(v.anchor).toBe("agreement-hash");
        const renamed = JSON.stringify({ ...AGREEMENT, name: "Kit hire" });
        expect(verifyStoredDocument(renamed, AGREEMENT_HASH, "agreement-hash").matches).toBe(true);
        const reclaused = JSON.stringify({ ...AGREEMENT, clauses: { [COMMERCE]: { x: 1 } } });
        expect(verifyStoredDocument(reclaused, AGREEMENT_HASH, "agreement-hash").matches).toBe(false);
    });

    it("an honest document reads the same as what was hashed — no differences", () => {
        const v = verifyStoredDocument(JSON.stringify(SPEC, null, 2), canonicalContentHash(SPEC), "content-hash");
        expect(v.differences).toEqual([]);
        expect(v.parsedCanonical).toBe(canonicalize(SPEC));
    });

    it("a REPEATED key is named: the text's first occurrence is not what was hashed", () => {
        // A reader of the text meets "Applicable law"; the parse, and so the
        // hash, keeps "Something else".
        const text = JSON.stringify(SPEC).replace(
            '"title":"Applicable law"',
            '"title":"Applicable law","title":"Something else"',
        );
        const hashed = { ...SPEC, title: "Something else" };
        const v = verifyStoredDocument(text, computeClauseKey(hashed), "content-hash");
        expect(v.matches).toBe(true);
        expect(v.differences).toEqual(["repeated-key"]);
        expect(v.parsedCanonical).toBe(canonicalize(hashed));
        expect(v.parsedCanonical).not.toContain("Applicable law");
    });

    it("a repeated key in DIFFERENT objects, or inside a string, is not a repetition", () => {
        const text = JSON.stringify({ a: { name: "x" }, b: { name: "y" }, c: '"name":"z","name"' });
        expect(verifyStoredDocument(text, "0x00", "content-hash").differences).toEqual([]);
    });

    it("a key the parse DROPS is named, and the hashed value carries none of it", () => {
        const text = '{"__proto__":{"admin":true},' + JSON.stringify(SPEC).slice(1);
        const v = verifyStoredDocument(text, computeClauseKey(SPEC), "content-hash");
        expect(v.matches).toBe(true);
        expect(v.differences).toEqual(["dropped-key"]);
        expect(v.parsedCanonical).not.toContain("admin");
    });

    it("bytes that will not parse carry no parsed value", () => {
        const v = verifyStoredDocument("not json at all", canonicalContentHash(SPEC), "content-hash");
        expect(v.parsedCanonical).toBeNull();
        expect(v.differences).toEqual([]);
    });

    it("compares hashes case-insensitively — hex casing is not a mismatch", () => {
        const anchored = computeClauseKey(SPEC);
        expect(verifyStoredDocument(canonicalize(SPEC), anchored.toUpperCase(), "content-hash").matches).toBe(true);
    });
});
