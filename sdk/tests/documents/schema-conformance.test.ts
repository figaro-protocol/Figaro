// Conformance corpus: the published agreement and process design JSON Schemas
// (`sdk/src/agreement.schema.json`, `sdk/src/process-design.schema.json`) and the
// reference composer and builder (`composeAuthoredAgreement`, `composeAuthoredProcessDesign`)
// MUST agree, in both forms each document takes. If they drift, a designer who
// validates a written file against the published schema could write one the
// seeding refuses, or a reader could accept a pinned document the builder would
// never have produced.
//
// Positive corpus: every reference agreement (`agreements/*.json`) and every
// reference process design (`process-designs/*.json`) passes the schema in its WRITTEN
// form, composes, and passes it again in its REGISTERED / PINNED form.
// Negative corpus: a malformed document fails BOTH the schema and the composer.
import { describe, expect, it } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { composeAuthoredAgreement, composeAuthoredProcessDesign } from "../../src/projection.js";
import { agreementHashOf, processDesignHashOf, type RegisteredAgreement } from "../../src/process.js";
import { jsonFilesIn, readAuthored, specSourceOfEveryClause } from "../specFixtures.js";
import agreementSchema from "../../src/agreement.schema.json" with { type: "json" };
import processDesignSchema from "../../src/process-design.schema.json" with { type: "json" };

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validAgreement = ajv.compile(agreementSchema);
const validProcessDesign = ajv.compile(processDesignSchema);

const specs = specSourceOfEveryClause();

const agreementFiles = jsonFilesIn("agreements");
const processDesignFiles = jsonFilesIn("process-designs");

const agreementsByName: Record<string, RegisteredAgreement> = {};
for (const file of agreementFiles) {
    agreementsByName[file.replace(/\.json$/, "")] = composeAuthoredAgreement(readAuthored("agreements", file), specs).document;
}

const errorsOf = (v: { errors?: unknown }) => JSON.stringify(v.errors);

// Each published schema is read on its own by an outside validator, so the
// definitions both use stand in both files rather than one naming the other.
describe("the definitions the two published schemas share", () => {
    const definitionsOf = (schema: object) => (schema as { $defs: Record<string, object> }).$defs;
    const shared = Object.keys(definitionsOf(agreementSchema)).filter((name) => name in definitionsOf(processDesignSchema));
    const ruleOf = (definition: object) => ({ ...definition, description: undefined });

    it("are the clause key, the clause name and the reference that is either", () => {
        expect(shared.sort()).toEqual(["clauseKey", "clauseName", "clauseRef"]);
    });

    it.each(shared)("%s states the same rule in both", (name) => {
        expect(ruleOf(definitionsOf(processDesignSchema)[name])).toEqual(ruleOf(definitionsOf(agreementSchema)[name]));
    });
});

describe("agreement.schema.json <-> composeAuthoredAgreement conformance", () => {
    it("the reference agreements are present (floor guard, not a census)", () => {
        expect(agreementFiles.length).toBeGreaterThanOrEqual(4);
    });

    it.each(agreementFiles)("%s passes the schema written, composes, and passes it registered", (file) => {
        const written = readAuthored("agreements", file);
        expect(validAgreement(written), `schema rejected the written ${file}: ${errorsOf(validAgreement)}`).toBe(true);
        const { document, agreementHash } = composeAuthoredAgreement(written, specs);
        expect(validAgreement(document), `schema rejected the registered ${file}: ${errorsOf(validAgreement)}`).toBe(true);
        expect(agreementHashOf(document)).toBe(agreementHash);
        for (const key of Object.keys(document.clauses)) expect(key).toMatch(/^0x[0-9a-f]{64}$/);
    });

    const negatives: ReadonlyArray<readonly [string, object]> = [
        ["no clauses", { name: "N" }],
        ["clauses not an object", { clauses: ["figaro-commerce"] }],
        ["an empty clause map (its key would be bytes32(0), which the registry refuses)", { clauses: {} }],
        ["a fill that is not an object", { clauses: { "figaro-commerce": {}, "figaro-handoff": 1 } }],
    ];
    it.each(negatives)("rejects (%s) in BOTH schema and composer", (_name, doc) => {
        expect(validAgreement(doc)).toBe(false);
        expect(() => composeAuthoredAgreement(doc, specs)).toThrow();
    });
});

describe("process-design.schema.json <-> composeAuthoredProcessDesign conformance", () => {
    it("the reference process designs are present (floor guard, not a census)", () => {
        expect(processDesignFiles.length).toBeGreaterThanOrEqual(4);
    });

    it.each(processDesignFiles)("%s passes the schema written, builds, and passes it pinned", (file) => {
        const written = readAuthored("process-designs", file);
        expect(validProcessDesign(written), `schema rejected the written ${file}: ${errorsOf(validProcessDesign)}`).toBe(true);
        const built = composeAuthoredProcessDesign(written, agreementsByName, specs);
        expect(validProcessDesign(built.processDesign), `schema rejected the pinned ${file}: ${errorsOf(validProcessDesign)}`).toBe(true);
        expect(processDesignHashOf(built.processDesign)).toMatch(/^0x[0-9a-f]{64}$/);
        for (const entry of built.processDesign.agreements) {
            expect(entry.agreementHash).toMatch(/^0x[0-9a-f]{64}$/);
            expect(agreementsByName[Object.keys(agreementsByName).find((n) => agreementHashOf(agreementsByName[n]) === entry.agreementHash) ?? ""]).toBeDefined();
        }
    });

    const negatives: ReadonlyArray<readonly [string, object]> = [
        ["no agreements", { name: "N" }],
        ["an empty agreements list", { agreements: [] }],
        ["an entry naming no agreement", { agreements: [{ id: "agreement-0" }] }],
        ["an entry writing clauses inline", { agreements: [{ id: "agreement-0", agreement: "counter-sale", clauses: {} }] }],
    ];
    it.each(negatives)("rejects (%s) in BOTH schema and builder", (_name, doc) => {
        expect(validProcessDesign(doc)).toBe(false);
        expect(() => composeAuthoredProcessDesign(doc, agreementsByName, specs)).toThrow();
    });

    // The designer's answers are presentation the builder passes through unread,
    // so a malformed `faq` entry is a SCHEMA-level rejection only.
    it("rejects a faq entry without its answer at the schema (the builder does not own faq)", () => {
        const doc = { agreements: [{ id: "agreement-0", agreement: "counter-sale" }], faq: [{ question: "Q?" }] };
        expect(validProcessDesign(doc)).toBe(false);
        expect(() => composeAuthoredProcessDesign(doc, agreementsByName, specs)).not.toThrow();
    });
});
