/**
 * `projectDesignTerms` reads a registered process design as terms, before any
 * seller is bound: per agreement, each clause whose spec is loaded, grouped
 * by its article, each content field tagged with who fills it, the
 * designer's value where the design sets one, the private mark, and the
 * later stages. A clause whose spec declares a private field is withheld as
 * its public form withholds it (`publicForm`): no value of it shows. Who
 * fills a field is checkout's own derivation
 * (`buyerAuthoredFields` less `mechanicallyFilledFieldNames`), so a field the
 * checkout walk computes is never shown as the buyer's.
 *
 * The specs are the canonical ones in `clauses/`, or lookalikes pinned from
 * them, served by key: no clause is named as a rule, and the tests locate
 * each by the key its spec hashes to. No chain, no browser.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";
import { projectDesignTerms, type ClauseTerms, type DesignTerms } from "@/lib/checkout/designTerms";
import { _resetClauseSpecCache_TESTING_ONLY, getClauseSpec, loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";
import { hydrateAuthored, pinSpec } from "./primeClauseSpecs";

const TOKEN = "0x6Bb43E3C52dd24CEeD652B9069A97cc9E21c99EB" as const;
const GEOCODER = "https://geocoder.invalid/search";

const raw = (name: string) => JSON.parse(readFileSync(path.resolve(process.cwd(), `../clauses/${name}.json`), "utf8"));
const withField = (spec: Record<string, unknown>, field: Record<string, unknown>) =>
    ({ ...spec, title: `${spec.title} (lookalike)`, fields: [...(spec.fields as unknown[]), field] });

/** A profile field (`divisor`), a derived one (`billedMassGrams`) and one
 *  buyer field. */
const DIMWEIGHT_PLUS = pinSpec(withField(raw("figaro-dimweight"), { name: "packagingNote", type: "string", required: false, label: "Packaging note" }));
/** A priced-lines field (`lineItems`): the checkout fills it from the cart. */
const COMMERCE = pinSpec(raw("figaro-commerce"));
/** A designer fill (`geocoder`) beside buyer fields. */
const GEOLOCATION = pinSpec(raw("figaro-geolocation"));
/** Catalog fields and a declared later stage. */
const COLD_CHAIN = pinSpec(raw("figaro-cold-chain"));
/** A clause that signs the empty anchor: its content is attested. */
const COURIER = pinSpec(raw("figaro-courier-process"));
/** An assembly-scoped clause the designer values. */
const UTILITY_TOKEN = pinSpec(raw("figaro-utility-token"));
/** A private set: one private buyer field and its blinding field. */
const PRIVATE_NOTE = pinSpec({
    ...raw("figaro-hazmat"),
    clauseId: "lookalike-private-note",
    title: "Private delivery note",
    fields: [
        { name: "deliveryNote", type: "string", required: true, disposition: "private", label: "Delivery note" },
        { name: "salt", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
    ],
    block: { ...raw("figaro-hazmat").block, checkout: { ...raw("figaro-hazmat").block.checkout, catalogueFills: [] } },
});
/** A private clause whose spec names its field among the designer's fills,
 *  which no tool honors for a private field (`clauseDesignFills`), and a
 *  design that carries a value for it anyway: the value never shows. */
const PRIVATE_DESIGNED = pinSpec({
    ...raw("figaro-hazmat"),
    clauseId: "lookalike-private-designed",
    title: "Private designer term",
    fields: [
        { name: "secretTerm", type: "string", required: true, disposition: "private", label: "Secret term" },
        { name: "salt", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
    ],
    block: {
        ...raw("figaro-hazmat").block,
        design: { ...raw("figaro-hazmat").block.design, fills: ["secretTerm"] },
        checkout: { ...raw("figaro-hazmat").block.checkout, catalogueFills: [] },
    },
});
const SECRET = "a value only the parties may read";
/** A clause key no registry served: its spec is never loaded. */
const UNSERVED = "0x00000000000000000000000000000000000000000000000000000000000000aa" as const;

async function load(...pins: { clauseKey: `0x${string}`; bytes: string }[]): Promise<void> {
    _resetClauseSpecCache_TESTING_ONLY();
    const byUri = new Map(pins.map((p) => [`mem://${p.clauseKey}`, p.bytes]));
    setClauseSpecFetcher(async (uri) => byUri.get(uri) ?? "");
    for (const p of pins) await loadClauseSpec(p.clauseKey, `mem://${p.clauseKey}`);
}

function design(): HydratedProcessDesign {
    return hydrateAuthored({
        assemblyClauses: { [UTILITY_TOKEN.clauseKey]: { currency: TOKEN } },
        agreements: [
            {
                id: "agreement-0",
                clauses: {
                    [COMMERCE.clauseKey]: {},
                    [GEOLOCATION.clauseKey]: { geocoder: GEOCODER },
                    [PRIVATE_NOTE.clauseKey]: {},
                    [PRIVATE_DESIGNED.clauseKey]: { secretTerm: SECRET },
                    [UNSERVED]: {},
                },
            },
            {
                id: "agreement-1",
                follows: ["agreement-0"],
                clauses: {
                    [DIMWEIGHT_PLUS.clauseKey]: {},
                    [COLD_CHAIN.clauseKey]: {},
                    [COURIER.clauseKey]: {},
                },
            },
        ],
    }, { compose: false });
}

const clause = (terms: DesignTerms, position: number, clauseKey: string): ClauseTerms | undefined =>
    terms.agreements.find((a) => a.position === position)?.articles.flatMap((g) => g.clauses).find((c) => c.clauseKey === clauseKey);
const field = (c: ClauseTerms | undefined, name: string) => c?.fields.find((f) => f.name === name);

describe("projectDesignTerms — a registered process design read as terms", () => {
    beforeAll(async () => { await load(DIMWEIGHT_PLUS, COMMERCE, GEOLOCATION, COLD_CHAIN, COURIER, UTILITY_TOKEN, PRIVATE_NOTE, PRIVATE_DESIGNED); });
    afterAll(() => _resetClauseSpecCache_TESTING_ONLY());

    it("lists every agreement in the design's own order, with which it follows", () => {
        const terms = projectDesignTerms(design());
        expect(terms.agreements.map((a) => [a.position, a.follows])).toEqual([[1, []], [2, [1]]]);
    });

    it("a field no list names is the buyer's", () => {
        const terms = projectDesignTerms(design());
        expect(field(clause(terms, 2, DIMWEIGHT_PLUS.clauseKey), "packagingNote")?.filledBy).toBe("buyer");
        expect(field(clause(terms, 1, GEOLOCATION.clauseKey), "origin")?.filledBy).toBe("buyer");
    });

    it("a field the checkout fills mechanically is never the buyer's", () => {
        const terms = projectDesignTerms(design());
        expect(field(clause(terms, 1, COMMERCE.clauseKey), "lineItems")?.filledBy).toBe("checkout");
        expect(field(clause(terms, 2, DIMWEIGHT_PLUS.clauseKey), "billedMassGrams")?.filledBy).toBe("checkout");
    });

    it("names the seller's profile and catalog as the filler, never a value", () => {
        const terms = projectDesignTerms(design());
        const divisor = field(clause(terms, 2, DIMWEIGHT_PLUS.clauseKey), "divisor");
        expect(divisor).toMatchObject({ filledBy: "profile", designerValue: null });
        const cold = clause(terms, 2, COLD_CHAIN.clauseKey);
        expect(cold?.fields.every((f) => f.filledBy === "catalog" && f.designerValue === null)).toBe(true);
    });

    it("shows the designer's value, public, in an agreement and in the terms of the whole design", () => {
        const terms = projectDesignTerms(design());
        expect(field(clause(terms, 1, GEOLOCATION.clauseKey), "geocoder")).toMatchObject({ filledBy: "designer", designerValue: [GEOCODER], private: false });
        const processTerm = terms.processTerms.flatMap((g) => g.clauses).find((c) => c.clauseKey === UTILITY_TOKEN.clauseKey);
        expect(field(processTerm, "currency")).toMatchObject({ filledBy: "designer", designerValue: [TOKEN] });
    });

    it("marks a private field, and lists no blinding field", () => {
        const terms = projectDesignTerms(design());
        const note = clause(terms, 1, PRIVATE_NOTE.clauseKey);
        expect(note?.fields.map((f) => [f.name, f.filledBy, f.private])).toEqual([["deliveryNote", "buyer", true]]);
    });

    it("withholds a private clause as its public form does: no value the design carries for it shows", () => {
        const terms = projectDesignTerms(design());
        const secret = clause(terms, 1, PRIVATE_DESIGNED.clauseKey);
        expect(secret).toMatchObject({ withheld: true });
        // No tool gives a private field to the designer: it falls to the buyer.
        expect(field(secret, "secretTerm")).toMatchObject({ filledBy: "buyer", designerValue: null, private: true });
        expect(JSON.stringify(terms)).not.toContain(SECRET);
        expect(clause(terms, 1, GEOLOCATION.clauseKey)?.withheld).toBe(false);
    });

    it("lists a later stage, and a clause that signs no content as attested", () => {
        const terms = projectDesignTerms(design());
        const cold = clause(terms, 2, COLD_CHAIN.clauseKey);
        expect(cold?.stages.map((s) => s.stage)).toEqual([1]);
        expect(cold?.stages[0].fields.map((f) => f.name)).toContain("observedMinC");
        const courier = clause(terms, 2, COURIER.clauseKey);
        expect(courier).toMatchObject({ commitsNoContent: true, fields: [] });
    });

    it("groups clauses by their spec's article", () => {
        const terms = projectDesignTerms(design());
        const second = terms.agreements.find((a) => a.position === 2)!;
        const articles = second.articles.map((g) => g.article);
        expect(new Set(articles).size).toBe(articles.length);
        for (const group of second.articles) {
            for (const c of group.clauses) expect(getClauseSpec(c.clauseKey)?.block?.design.article).toBe(group.article);
        }
    });

    it("leaves out a clause with no spec, and says the read is incomplete", () => {
        const terms = projectDesignTerms(design());
        expect(clause(terms, 1, UNSERVED)).toBeUndefined();
        expect(terms.agreements.find((a) => a.position === 1)?.articles.flatMap((g) => g.clauses)).toHaveLength(4);
        expect(terms.incomplete).toBe(true);
    });

    it("leaves out an agreement whose registered agreement does not carry what the design names", () => {
        const hydrated = design();
        const second = hydrated.assembly.agreements[1];
        hydrated.assembly.agreements[1] = { ...second, clauses: { [GEOLOCATION.clauseKey]: { geocoder: GEOCODER } } };
        const terms = projectDesignTerms(hydrated);
        expect(terms.agreements.map((a) => a.position)).toEqual([1]);
        expect(terms.incomplete).toBe(true);
    });

    it("is complete when every clause and agreement was read", () => {
        const hydrated = design();
        const first = hydrated.assembly.agreements[0];
        const doc = hydrated.agreements[first.agreementHash.toLowerCase() as `0x${string}`];
        const { [UNSERVED]: _unserved, ...served } = doc.clauses;
        hydrated.agreements[first.agreementHash.toLowerCase() as `0x${string}`] = { clauses: served };
        expect(projectDesignTerms(hydrated).incomplete).toBe(false);
    });
});
