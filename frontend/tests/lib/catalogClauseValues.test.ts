import { keccak256, toHex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import {
    catalogClausesForBindings,
    catalogFieldsOfClause,
    validateCatalogClauseValues,
} from "@/lib/registries/catalogClauseValues";
import { _resetClauseSpecCache_TESTING_ONLY } from "@/lib/shared/clauseSpecSource";
import type { CatalogItemMetadata } from "@/lib/registries/memberCatalogMetadata";
import { authoredSpecSet, primeClauseSpecs } from "./primeClauseSpecs";

/** The key of a spec in clauses/ — computed from its file, so it holds with
 *  the cache empty too. */
const KEY = (name: string): string => authoredSpecSet().list().find((s) => s.clauseId === name)!.clauseKey;

afterEach(() => {
    _resetClauseSpecCache_TESTING_ONLY();
});

const baseItem = (clauseValues?: CatalogItemMetadata["clauseValues"]): CatalogItemMetadata => ({
    id: "i1",
    name: "Widget",
    price: "1",
    available: true,
    ...(clauseValues && { clauseValues }),
});

describe("validateCatalogClauseValues — off-chain gate, reused validator", () => {
    it("passes conforming values against the registered spec", async () => {
        await primeClauseSpecs(["figaro-freight-class", "figaro-cold-chain"]);
        const errors = validateCatalogClauseValues(baseItem({
            [KEY("figaro-freight-class")]: { nmfcClass: "100" },
            [KEY("figaro-cold-chain")]: { tempClass: "refrigerated", tempMinC: 2, tempMaxC: 8, recordingIntervalSeconds: 900 },
        }));
        expect(errors).toEqual([]);
    });

    it("flags a value outside the clause's enum", async () => {
        await primeClauseSpecs(["figaro-freight-class"]);
        const errors = validateCatalogClauseValues(baseItem({
            [KEY("figaro-freight-class")]: { nmfcClass: "999" }, // not one of the 18 NMFC classes
        }));
        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0]).toContain("figaro-freight-class");
    });

    it("flags a missing required field", async () => {
        await primeClauseSpecs(["figaro-hazmat"]);
        const errors = validateCatalogClauseValues(baseItem({
            [KEY("figaro-hazmat")]: { hazardClass: "3" }, // missing unNumber + properShippingName
        }));
        expect(errors.length).toBeGreaterThan(0);
    });

    it("no clauseValues → no errors", () => {
        expect(validateCatalogClauseValues(baseItem())).toEqual([]);
    });

    it("a clause whose spec is not loaded is skipped, not failed (resolved-empty)", () => {
        // Empty cache: nothing to validate against — do not fail the seller.
        expect(validateCatalogClauseValues(baseItem({
            [KEY("figaro-freight-class")]: { nmfcClass: "whatever" },
        }))).toEqual([]);
    });
});

/** A `ProcessDesignChoice`-shaped row, reduced to the two fields the derivation
 *  reads. The real rows come from `useProcessDesignChoices` (chain → IPFS). */
const choice = (processDesignHash: string, clauses: readonly string[] | null) => ({ processDesignHash, clauses });
/** A stand-in process design hash per named process design — a binding names its
 *  process design by the full hash. */
const H = (label: string) => keccak256(toHex(label));

describe("catalogClausesForBindings — the bindings decide which item fields exist", () => {
    it("asks for nothing before a process design is bound", async () => {
        await primeClauseSpecs();
        expect(catalogClausesForBindings([], [
            choice(H("haul"), [KEY("figaro-commerce"), KEY("figaro-hazmat"), KEY("figaro-freight-class")]),
        ])).toEqual([]);
    });

    it("asks only for the catalog-authored clauses the bound process design composes", async () => {
        await primeClauseSpecs();
        const derived = catalogClausesForBindings(
            [{ processDesignHash: H("haul") }],
            [
                choice(H("haul"), [KEY("figaro-commerce"), KEY("figaro-freight-class")]),
                choice(H("reefer"), [KEY("figaro-commerce"), KEY("figaro-cold-chain"), KEY("figaro-hazmat")]),
            ],
        );
        // figaro-commerce declares no catalogueFills, so it contributes no
        // clause; the UNBOUND reefer process design's cold-chain
        // and hazmat stay out of a haul seller's catalog entirely.
        expect(derived.map((c) => c.clauseId)).toEqual(["figaro-freight-class"]);
    });

    it("a seller of one mug, bound to a counter-sale process design, is asked for no logistics fields", async () => {
        await primeClauseSpecs();
        expect(catalogClausesForBindings(
            [{ processDesignHash: H("pos") }],
            [choice(H("pos"), [KEY("figaro-commerce")])],
        )).toEqual([]);
    });

    it("unions the clauses of every bound process design", async () => {
        await primeClauseSpecs();
        const derived = catalogClausesForBindings(
            [{ processDesignHash: H("haul") }, { processDesignHash: H("reefer") }],
            [
                choice(H("haul"), [KEY("figaro-freight-class")]),
                choice(H("reefer"), [KEY("figaro-cold-chain")]),
                choice(H("data"), [KEY("figaro-data-license")]),
            ],
        );
        expect(derived.map((c) => c.clauseId).sort())
            .toEqual(["figaro-cold-chain", "figaro-freight-class"]);
    });

    it("a bound process design whose process design has not resolved contributes nothing, not everything", async () => {
        await primeClauseSpecs();
        expect(catalogClausesForBindings(
            [{ processDesignHash: H("haul") }],
            [choice(H("haul"), null)],
        )).toEqual([]);
    });

    it("a binding with no matching published process design asks for nothing", async () => {
        await primeClauseSpecs();
        expect(catalogClausesForBindings(
            [{ processDesignHash: H("withdrawn") }],
            [choice(H("haul"), [KEY("figaro-hazmat")])],
        )).toEqual([]);
    });

    it("is empty while the clause specs are uncached — resolved-empty, never a guess", () => {
        expect(catalogClausesForBindings(
            [{ processDesignHash: H("haul") }],
            [choice(H("haul"), [KEY("figaro-freight-class")])],
        )).toEqual([]);
    });

    it("carries a newly registered product-property clause with no code change", async () => {
        await primeClauseSpecs();
        // Nothing here names a clause: whatever the registry says declares
        // catalogueFills, and the bound process design composes, is asked for.
        const everyCatalogClause = catalogClausesForBindings(
            [{ processDesignHash: H("everything") }],
            [choice(H("everything"), [
                KEY("figaro-freight-class"), KEY("figaro-hazmat"), KEY("figaro-cold-chain"), KEY("figaro-data-license"),
            ])],
        );
        expect(everyCatalogClause.length).toBe(4);
        for (const { clauseKey } of everyCatalogClause) {
            expect(catalogFieldsOfClause(clauseKey).length).toBeGreaterThan(0);
        }
    });
});

describe("catalogFieldsOfClause — only the clause's own catalog fills", () => {
    it("returns the fields the clause assigns to the catalog, in spec order", async () => {
        await primeClauseSpecs(["figaro-freight-class"]);
        expect(catalogFieldsOfClause(KEY("figaro-freight-class")).map((f) => f.name))
            .toEqual(["nmfcClass", "nmfcItem"]);
    });

    it("leaves out fields the clause assigns to another source", async () => {
        await primeClauseSpecs(["figaro-commerce"]);
        // The commerce clause's fields are the buyer's checkout particulars —
        // none of them is the catalog's to author.
        expect(catalogFieldsOfClause(KEY("figaro-commerce"))).toEqual([]);
    });

    it("is empty for an unloaded spec", () => {
        expect(catalogFieldsOfClause(KEY("figaro-freight-class"))).toEqual([]);
    });
});
