import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROVENANCE_LEAF_KEY, anchorClauseSpec, canonicalize, type Anchored } from "@figaro-protocol/sdk";
import {
    getClauseSpec,
    getClauseSpecLoadError,
    listKnownClauses,
    loadClauseSpec,
    setClauseSpecFetcher,
    clauseIsProcessLog,
    clauseCatalogFills,
    clauseDesignFills,
    clauseProfileFills,
    listCatalogSourcedClauses,
    listProfileSourcedClauses,
    clauseLadderField,
    labelEnumValue,
    specSource,
    describeAttestation,
    groupClausesByArticle,
    _resetClauseSpecCache_TESTING_ONLY,
} from "@/lib/shared/clauseSpecSource";
import { catalogFieldsOfClause } from "@/lib/registries/catalogClauseValues";
import { keyOf, pinSpec, primeClauseSpecs } from "./primeClauseSpecs";

/** Serve `document`'s canonical bytes from every URI and return its key —
 *  what the registry holds for a correctly published spec. */
function serve(document: unknown): `0x${string}` {
    const { clauseKey, bytes } = pinSpec(document);
    setClauseSpecFetcher(async () => bytes);
    return clauseKey;
}

const UNKNOWN_KEY = `0x${"ab".repeat(32)}` as const;

afterEach(() => {
    _resetClauseSpecCache_TESTING_ONLY();
});

describe("clauseSpecSource — chain-only cache", () => {
    it("starts empty — no bundled specs, nothing resolves before a load", () => {
        expect(listKnownClauses()).toEqual([]);
        expect(getClauseSpec(UNKNOWN_KEY)).toBeUndefined();
    });

    it("resolves a canonical off-chain spec synchronously by its key after an explicit load", async () => {
        await primeClauseSpecs(["figaro-commerce"]);
        const key = keyOf("figaro-commerce");
        expect(listKnownClauses()).toContainEqual({ clauseKey: key, clauseId: "figaro-commerce", version: 1 });
        expect(getClauseSpec(key)?.clauseId).toBe("figaro-commerce");
        expect(getClauseSpec(key)?.clauseKey).toBe(key);
        // The key is case-insensitive at the read.
        expect(getClauseSpec(key.toUpperCase().replace("0X", "0x"))?.clauseId).toBe("figaro-commerce");
    });

    it("returns undefined for an unknown key without throwing", () => {
        expect(getClauseSpec(UNKNOWN_KEY)).toBeUndefined();
        expect(getClauseSpecLoadError(UNKNOWN_KEY)).toBeUndefined();
    });
});

describe("clauseSpecSource — catalog-authored fills (derive, not hardcode)", () => {
    it("reads block.checkout.catalogueFills; the set is derived from the registry", async () => {
        await primeClauseSpecs();
        // The three product-property clauses declare catalog-authored fields.
        expect(clauseCatalogFills(keyOf("figaro-freight-class")).length).toBeGreaterThan(0);
        expect(clauseCatalogFills(keyOf("figaro-hazmat")).length).toBeGreaterThan(0);
        expect(clauseCatalogFills(keyOf("figaro-cold-chain"))).toContain("tempClass");
        // A commerce / coordination clause does not.
        expect(clauseCatalogFills(keyOf("figaro-commerce"))).toEqual([]);
        expect(clauseCatalogFills(keyOf("figaro-geolocation"))).toEqual([]);
        expect(listCatalogSourcedClauses().map((c) => c.clauseId).sort()).toEqual([
            "figaro-cold-chain",
            "figaro-data-license",
            "figaro-freight-class",
            "figaro-hazmat",
        ]);
    });

    it("an unloaded clause has no catalog fills; the empty cache derives an empty set", () => {
        expect(clauseCatalogFills(UNKNOWN_KEY)).toEqual([]);
        expect(listCatalogSourcedClauses()).toEqual([]);
    });
});

describe("clauseSpecSource — a private field is never offered to a fill list", () => {
    const BLINDING = { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true };

    it("drops a private field a stranger's spec names in design.fills, catalogueFills or profileFills: those values are pinned in plain text", async () => {
        const key = serve({
            clauseId: "test-private-filled",
            version: 1,
            title: "Private filled",
            description: "A private set whose block names its fields in every fill list.",
            fields: [{ name: "grade", type: "enum", values: ["a", "b"], required: true, disposition: "private" }, BLINDING],
            block: {
                design: { article: "terms", nestsUnder: null, fills: ["grade", "blinding"], composes: null },
                checkout: { catalogueFills: ["grade"], profileFills: ["grade", "blinding"] },
                runtime: { interaction: null },
            },
        });
        await loadClauseSpec(key, "ipfs://fake-private-fills");
        expect(getClauseSpec(key)?.block?.checkout.catalogueFills).toEqual(["grade"]);
        expect(clauseDesignFills(key)).toEqual([]);
        expect(clauseCatalogFills(key)).toEqual([]);
        expect(clauseProfileFills(key)).toEqual([]);
        expect(catalogFieldsOfClause(key)).toEqual([]);
        expect(listCatalogSourcedClauses()).toEqual([]);
        expect(listProfileSourcedClauses()).toEqual([]);
    });

    it("keeps a public field the same lists name", async () => {
        const key = serve({
            clauseId: "test-public-filled",
            version: 1,
            title: "Public filled",
            description: "A public set whose block names its field in every fill list.",
            fields: [{ name: "grade", type: "enum", values: ["a", "b"], required: true }],
            block: {
                design: { article: "terms", nestsUnder: null, fills: ["grade"], composes: null },
                checkout: { catalogueFills: ["grade"], profileFills: ["grade"] },
                runtime: { interaction: null },
            },
        });
        await loadClauseSpec(key, "ipfs://fake-public-fills");
        expect(clauseDesignFills(key)).toEqual(["grade"]);
        expect(clauseCatalogFills(key)).toEqual(["grade"]);
        expect(clauseProfileFills(key)).toEqual(["grade"]);
        expect(catalogFieldsOfClause(key).map((f) => f.name)).toEqual(["grade"]);
    });
});

describe("clauseSpecSource — async loadClauseSpec via fetcher", () => {
    it("fetches the pinned bytes, verifies them against the key, parses, and caches", async () => {
        const key = serve({
            clauseId: "test-remote-v1",
            version: 1,
            title: "Test Remote",
            description: "Remote spec for unit test.",
            fields: [
                { name: "x", type: "string", required: true },
            ],
        });
        const spec = await loadClauseSpec(key, "ipfs://fake");
        expect(spec.clauseId).toBe("test-remote-v1");
        expect(spec.clauseKey).toBe(key);
        // Subsequent sync lookup should resolve to the cached entry
        expect(getClauseSpec(key)?.clauseId).toBe("test-remote-v1");
    });

    it("accepts the bytes as a Uint8Array as well as their exact text", async () => {
        const { clauseKey, bytes } = pinSpec({ clauseId: "test-bytes", version: 1, title: "Bytes", description: "d", fields: [{ name: "x", type: "string", required: true }] });
        setClauseSpecFetcher(async () => new TextEncoder().encode(bytes));
        expect((await loadClauseSpec(clauseKey, "ipfs://fake")).clauseId).toBe("test-bytes");
    });

    it("the SpecSource adapter carries the key and EVERY collection hint — designFills included (a dropped hint silently strips designer values at publish)", async () => {
        const key = serve({
            clauseId: "test-designer-fills",
            version: 1,
            title: "Test Designer Fills",
            description: "Designer-fills spec for the hint-passthrough regression.",
            fields: [{ name: "x", type: "string", required: true }],
            block: {
                design: { article: "resolution", nestsUnder: null, fills: ["x"], composes: null },
                checkout: { catalogueFills: ["x"], profileFills: [] },
                runtime: { interaction: null },
            },
        });
        await loadClauseSpec(key, "ipfs://fake-fills");
        const view = specSource().get(key);
        expect(view?.clauseKey).toBe(key);
        expect(view?.hints?.article).toBe("resolution");
        expect(view?.hints?.designFills).toEqual(["x"]);
        expect(view?.hints?.catalogueFills).toEqual(["x"]);
    });

    it("the SpecSource adapter carries a stranger's time-window and endpoints marks under its own field names", async () => {
        const key = serve({
            clauseId: "test-rental-route",
            version: 1,
            title: "Test Rental Route",
            description: "Marks for the rate quantity sources.",
            fields: [
                { name: "returnBy", type: "string", format: "iso-datetime", required: true },
                { name: "pickUpAt", type: "string", format: "iso-datetime", required: true },
            ],
            block: {
                design: { article: "scheduling", nestsUnder: null, fills: [], composes: null },
                checkout: { timeWindow: { start: "pickUpAt", end: "returnBy" }, endpoints: { from: "pickUpAt", to: "returnBy" } },
                runtime: { interaction: null },
            },
        });
        await loadClauseSpec(key, "ipfs://fake-marks");
        const view = specSource().get(key);
        expect(view?.hints?.timeWindow).toEqual({ start: "pickUpAt", end: "returnBy" });
        expect(view?.hints?.endpoints).toEqual({ from: "pickUpAt", to: "returnBy" });
    });

    it("rejects when the bytes fail to parse as a spec", async () => {
        const key = serve({ not: "a spec" });
        await expect(loadClauseSpec(key, "ipfs://fake")).rejects.toThrow(/failed to parse/);
        expect(getClauseSpecLoadError(key)).toMatch(/failed to parse/);
    });

    it("rejects bytes that do not hash to the key, and never caches them", async () => {
        const spec = { clauseId: "test-anchor", version: 1, title: "Anchored", description: "d", fields: [{ name: "x", type: "string", required: true }] };
        const { clauseKey } = pinSpec(spec);
        serve({ ...spec, title: "Served by a gateway that changed it" });
        await expect(loadClauseSpec(clauseKey, "ipfs://fake")).rejects.toThrow(/integrity failure/);
        expect(getClauseSpec(clauseKey)).toBeUndefined();
        expect(getClauseSpecLoadError(clauseKey)).toMatch(/integrity failure/);
    });

    it("checks the spec without its block: another byte form verifies", async () => {
        const spec = { clauseId: "test-bytes-form", version: 1, title: "Form", description: "d", fields: [{ name: "x", type: "string", required: true }] };
        const { clauseKey } = pinSpec(spec);
        setClauseSpecFetcher(async () => JSON.stringify(spec, null, 2));
        expect((await loadClauseSpec(clauseKey, "ipfs://fake")).title).toBe("Form");
    });

    it("verifies a spec fetched under a key whose block differs from the designer's, and reads the block it fetched", async () => {
        const designed = JSON.parse(readFileSync(path.resolve(process.cwd(), "../clauses/figaro-geolocation.json"), "utf8"));
        const { clauseKey } = pinSpec(designed);
        const restyled = structuredClone(designed);
        restyled.block.design.article = "resolution";
        restyled.block.runtime.interaction = null;
        setClauseSpecFetcher(async () => canonicalize(restyled));
        const loaded = await loadClauseSpec(clauseKey, "ipfs://restyled");
        expect(loaded.clauseKey).toBe(clauseKey);
        expect(loaded.block?.design.article).toBe("resolution");
        expect(getClauseSpecLoadError(clauseKey)).toBeUndefined();
    });

    it("refuses a spec fetched under the key whose fields differ from the designer's", async () => {
        const designed = JSON.parse(readFileSync(path.resolve(process.cwd(), "../clauses/figaro-geolocation.json"), "utf8"));
        const { clauseKey } = pinSpec(designed);
        const changed = structuredClone(designed);
        changed.fields[1].type = "integer";
        setClauseSpecFetcher(async () => canonicalize(changed));
        await expect(loadClauseSpec(clauseKey, "ipfs://changed")).rejects.toThrow(/integrity failure/);
        expect(getClauseSpec(clauseKey)).toBeUndefined();
        expect(getClauseSpecLoadError(clauseKey)).toMatch(/integrity failure/);
    });
});

describe("clauseSpecSource — valueLabels humanize runtime enum codes (audit workstream B)", () => {
    it("clauseLadderField carries the spec's valueLabels (so the capability deriver can humanize)", async () => {
        await primeClauseSpecs(["figaro-merchant-process"]);
        const ladder = clauseLadderField(keyOf("figaro-merchant-process"));
        expect(ladder?.name).toBe("eventType");
        expect(ladder?.valueLabels?.["prep-started"]).toBe("Preparation started");
        expect(ladder?.valueLabels?.["handed-off"]).toBe("Handed off");
    });

    it("describeAttestation names a ladder's event, and never names a content enum's first value", async () => {
        await primeClauseSpecs(["figaro-merchant-process", "figaro-modalities"]);
        expect(describeAttestation(keyOf("figaro-merchant-process"), 0).eventCode).toBe(clauseLadderField(keyOf("figaro-merchant-process"))!.values[0]);
        const modality = describeAttestation(keyOf("figaro-modalities"), 0);
        expect(modality.eventLabel).toBe("attested to this clause");
        expect(modality.eventCode).toBe("stage-0");
        expect(describeAttestation(keyOf("figaro-modalities"), 1).eventLabel).toBe("stage 1");
    });

    it("labelEnumValue humanizes a raw code via valueLabels, and falls back to the raw token when unlabeled", async () => {
        await primeClauseSpecs(["figaro-modalities"]);
        const field = getClauseSpec(keyOf("figaro-modalities"))?.fields.find((f) => f.type === "enum");
        expect(labelEnumValue(field, "consume-onsite")).toBe("Consume on-site");
        expect(labelEnumValue(field, "virtual")).toBe("Virtual");
        // Fallback: an unlabeled value renders as its raw token (never blank).
        expect(labelEnumValue(field, "unlabeled-code")).toBe("unlabeled-code");
    });
});

describe("clauseLadderField — the runtime ladder is the field block.runtime.ladder marks, never the first enum", () => {
    /** A stranger's process-log clause: an id and field names no reference
     *  spec has, two enum fields, and the given runtime part. */
    const stranger = (runtime: Record<string, unknown>) => ({
        clauseId: "stranger-milestones", version: 1, title: "Milestones", description: "A clause of the test's own.",
        fields: [
            { name: "grade", type: "enum", values: ["a", "b"], required: true },
            { name: "milestone", type: "enum", values: ["dug", "poured", "cured"], valueLabels: { dug: "Dug" }, required: true },
        ],
        stages: {},
        block: { design: { article: "attestations" }, runtime },
    });
    const load = async (document: unknown) => {
        const key = serve(document);
        await loadClauseSpec(key, "mem://stranger");
        return key;
    };

    it("a stranger's clause with enum fields and no mark gets no ladder", async () => {
        expect(clauseLadderField(await load(stranger({})))).toBeNull();
    });

    it("a stranger's clause that marks its second enum gets that field as its ladder", async () => {
        const ladder = clauseLadderField(await load(stranger({ ladder: "milestone" })));
        expect(ladder?.name).toBe("milestone");
        expect(ladder?.values).toEqual(["dug", "poured", "cured"]);
        expect(labelEnumValue(ladder, "dug")).toBe("Dug");
    });

    it("a mark the spec's own fields contradict marks nothing", async () => {
        expect(clauseLadderField(await load(stranger({ ladder: "absent" })))).toBeNull();
        const textField = { ...stranger({ ladder: "note" }), fields: [{ name: "note", type: "string", required: true }] };
        expect(clauseLadderField(await load(textField))).toBeNull();
    });
});

describe("clauseIsProcessLog — classified by the attestations article, never by field shape", () => {
    it("a process-log clause (attestations article) IS a lifecycle", async () => {
        await primeClauseSpecs(["figaro-merchant-process", "figaro-courier-process"]);
        expect(clauseIsProcessLog(keyOf("figaro-merchant-process"))).toBe(true);
        expect(clauseIsProcessLog(keyOf("figaro-courier-process"))).toBe(true);
    });

    it("a committed-choice enum clause (coordination article) is NOT a lifecycle", async () => {
        // Regression: "has an enum" misread modalities as a
        // process-log — fabricated seller capabilities and skipped off-chain
        // validation at both sign points.
        await primeClauseSpecs(["figaro-modalities"]);
        // It has an enum field, marks no ladder, and declares coordination.
        expect(clauseLadderField(keyOf("figaro-modalities"))).toBeNull();
        expect(clauseIsProcessLog(keyOf("figaro-modalities"))).toBe(false);
    });

    it("the commerce clause is NOT a lifecycle (the earlier collision)", async () => {
        await primeClauseSpecs(["figaro-commerce"]);
        expect(clauseIsProcessLog(keyOf("figaro-commerce"))).toBe(false);
    });

    it("an unknown clause is not a lifecycle (false while uncached)", () => {
        expect(clauseIsProcessLog(UNKNOWN_KEY)).toBe(false);
    });
});

describe("a clause is its spec — two specs that share a name are two clauses", () => {
    const base = { clauseId: "multi-v", version: 1, title: "Multi v1", description: "d", fields: [{ name: "x", type: "string", required: true }] };

    it("two specs of one name coexist as co-equal cache entries, each read by its own key", async () => {
        const v2 = { ...base, version: 2, title: "Multi v2" };
        const a = pinSpec(base);
        const b = pinSpec(v2);
        setClauseSpecFetcher(async (uri) => (uri.includes("v2") ? b.bytes : a.bytes));
        await loadClauseSpec(a.clauseKey, "ipfs://fake-v1");
        await loadClauseSpec(b.clauseKey, "ipfs://fake-v2");
        expect(getClauseSpec(a.clauseKey)?.title).toBe("Multi v1");
        expect(getClauseSpec(b.clauseKey)?.title).toBe("Multi v2");
        expect(listKnownClauses().filter((c) => c.clauseId === "multi-v")).toHaveLength(2);
        expect(() => keyOf("multi-v")).toThrow(/2 loaded specs match/);
        expect(keyOf("multi-v", 2)).toBe(b.clauseKey);
    });

    it("a lookalike — same name, same version, different bytes — is a different key and shares nothing", async () => {
        const lookalike = { ...base, description: "a lookalike" };
        const a = pinSpec(base);
        const b = pinSpec(lookalike);
        expect(b.clauseKey).not.toBe(a.clauseKey);
        setClauseSpecFetcher(async (uri) => (uri.includes("look") ? b.bytes : a.bytes));
        await loadClauseSpec(b.clauseKey, "ipfs://lookalike");
        expect(getClauseSpec(b.clauseKey)?.description).toBe("a lookalike");
        expect(getClauseSpec(a.clauseKey)).toBeUndefined();
    });

    it("a load error belongs to the key that failed, not to the name", async () => {
        const good = pinSpec(base);
        const other = { ...base, version: 2 };
        const otherKey = pinSpec(other).clauseKey;
        serve({ ...other, title: "Changed by a gateway" });
        await expect(loadClauseSpec(otherKey, "ipfs://fake")).rejects.toThrow(/integrity failure/);
        expect(getClauseSpecLoadError(otherKey)).toMatch(/integrity failure/);
        expect(getClauseSpecLoadError(good.clauseKey)).toBeUndefined();
    });

    it("the drawer's grouping lists one row per key, labeled by the spec's own name and version", async () => {
        const a = pinSpec(base);
        const b = pinSpec({ ...base, version: 2, title: "Multi v2" });
        setClauseSpecFetcher(async (uri) => (uri.includes("v2") ? b.bytes : a.bytes));
        await loadClauseSpec(a.clauseKey, "ipfs://fake-v1");
        await loadClauseSpec(b.clauseKey, "ipfs://fake-v2");
        const rows = groupClausesByArticle().flatMap((g) => g.clauses);
        expect(rows.map((r) => r.clauseKey)).toEqual([a.clauseKey, b.clauseKey]);
        expect(rows.map((r) => `${r.clauseId}@${r.version}`)).toEqual(["multi-v@1", "multi-v@2"]);
    });
});

describe("Anchored — a document is anchored only when an anchor function returned it", () => {
    it("a fetched document does not type as anchored; the anchor function's result does", () => {
        const fetched = { clauseId: "test-type", version: 1 };
        // @ts-expect-error a fetched document is not anchored until an anchor function verifies it
        const unverified: Anchored<typeof fetched> = fetched;
        const bytes = canonicalize(fetched);
        const verified: Anchored<unknown> | null = anchorClauseSpec(bytes, pinSpec(fetched).clauseKey);
        // The refused assignment above is the assertion on `unverified`: the
        // type check fails this file if it ever compiles.
        void unverified;
        expect(verified).toEqual(fetched);
        // The anchor function refuses a document under a key it does not hash to.
        expect(anchorClauseSpec(bytes, `0x${"00".repeat(32)}`)).toBeNull();
    });
});

describe("the agreement format's provenance leaf — the reserved key, never a clause", () => {
    it("resolves to no spec", () => {
        expect(getClauseSpec(PROVENANCE_LEAF_KEY)).toBeUndefined();
    });

    it("is described as the agreement's provenance leaf, by the format constant", () => {
        expect(describeAttestation(PROVENANCE_LEAF_KEY, 0)).toEqual({
            clauseTitle: "Assembly provenance",
            eventLabel: "provenance attested",
            eventCode: "provenance-leaf",
        });
        expect(describeAttestation(PROVENANCE_LEAF_KEY.toUpperCase().replace("0X", "0x"), 0).eventCode).toBe("provenance-leaf");
    });
});
