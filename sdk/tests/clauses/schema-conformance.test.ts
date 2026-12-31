// Conformance corpus: the published clause-spec JSON Schema
// (`sdk/src/clauses/clause-spec.schema.json`) and the reference parser
// (`parseClauseSpec`) MUST agree. If they drift, a contributor who validates
// against the published schema could write a clause the parser rejects (or vice
// versa) — the exact "the schema is undefined" gap this artifact closes.
//
// Positive corpus: every shipped example spec must pass BOTH.
// Negative corpus: a malformed spec must fail BOTH.
import { describe, expect, it } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { parseClauseSpec } from "../../src/clauses/spec.js";
import { parseProjectionHints } from "../../src/projection.js";
import schema from "../../src/clauses/clause-spec.schema.json" with { type: "json" };
import { BLINDING_FIELD, SECRET_FIELD, jsonFilesIn, rawSpecWith, readAuthored, OPEN_FIELD } from "../specFixtures.js";

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateAgainstSchema = ajv.compile(schema);

const exampleFiles = jsonFilesIn("clauses");

/** Each part of `block` and the attributes the published schema declares for
 *  it, read from `$defs.block`: `design` → `$defs.blockDesign`, and so on. */
const BLOCK_PARTS: Record<string, string[]> = (() => {
    type Def = { properties: Record<string, { $ref?: string }> };
    const defs = schema.$defs as unknown as Record<string, Def>;
    return Object.fromEntries(Object.entries(defs.block!.properties).map(([part, { $ref }]) => {
        const def = defs[$ref!.replace("#/$defs/", "")]!;
        return [part, Object.keys(def.properties)];
    }));
})();

describe("clause-spec.schema.json <-> parseClauseSpec conformance", () => {
    it("the canonical clause set is present (floor guard, not a census — `ls clauses/` derives the count)", () => {
        expect(exampleFiles.length).toBeGreaterThanOrEqual(16);
    });

    it.each(exampleFiles)("%s validates against BOTH the published schema and the parser", (file) => {
        const spec = readAuthored("clauses", file);
        const schemaOk = validateAgainstSchema(spec);
        expect(schemaOk, `schema rejected ${file}: ${JSON.stringify(validateAgainstSchema.errors)}`).toBe(true);
        expect(parseClauseSpec(spec).ok, `parser rejected ${file}`).toBe(true);
    });

    const negatives: ReadonlyArray<readonly [string, unknown]> = [
        ["missing clauseId", { version: 1, title: "T", description: "D", fields: [] }],
        ["enum field with no values", rawSpecWith([{ name: "s", type: "enum", required: true }])],
        ["array field with no items", rawSpecWith([{ name: "a", type: "array", required: true }])],
    ];
    it.each(negatives)("rejects (%s) in BOTH schema and parser", (_name, spec) => {
        expect(validateAgainstSchema(spec)).toBe(false);
        expect(parseClauseSpec(spec).ok).toBe(false);
    });

    // The cases on which the two once disagreed. Each is a field, and the
    // verdict both must give.
    const one = (field: Record<string, unknown>) => rawSpecWith([{ name: "v", required: true, ...field }]);
    const list = (items: Record<string, unknown>) => one({ type: "array", items });
    const agreed: ReadonlyArray<readonly [string, unknown, boolean]> = [
        // An enum holds one value or more.
        ["an enum with no values", one({ type: "enum", values: [] }), false],
        ["an enum with one value", one({ type: "enum", values: ["a"] }), true],
        // A bigint bound is a decimal string.
        ["a bigint min written as a number", one({ type: "bigint", min: 5 }), false],
        ["a bigint max that is not a number", one({ type: "bigint", max: "x" }), false],
        ["a bigint min and max as decimal strings", one({ type: "bigint", min: "-1", max: "5" }), true],
        // A default has the shape of its field's type, and an object carries none.
        ["a string default that is a number", one({ type: "string", required: false, default: 5 }), false],
        ["a boolean default that is a string", one({ type: "boolean", required: false, default: "true" }), false],
        ["an enum default that is a number", one({ type: "enum", values: ["a"], required: false, default: 0 }), false],
        ["an array default that is a string", one({ type: "array", items: { type: "string" }, required: false, default: "a" }), false],
        ["a bigint default that is a number", one({ type: "bigint", required: false, default: 5 }), false],
        ["a bigint default that is signed", one({ type: "bigint", required: false, default: "-5" }), false],
        ["an object default", one({ type: "object", fields: [], required: false, default: [] }), false],
        ["a default of each type's own shape", rawSpecWith([
            { name: "s", type: "string", required: false, default: "a" },
            { name: "b", type: "boolean", required: false, default: true },
            { name: "e", type: "enum", values: ["a"], required: false, default: "a" },
            { name: "l", type: "array", items: { type: "string" }, required: false, default: ["a"] },
            { name: "n", type: "bigint", required: false, default: "5" },
        ]), true],
        // A list item's own name and required are replaced, and still hold their shapes.
        ["a list item with an empty name", list({ type: "string", name: "" }), false],
        ["a list item whose required is a string", list({ type: "string", required: "x" }), false],
        ["a list item with a name and a required", list({ type: "string", name: "line", required: false }), true],
        // An attribute of another field type is refused, whatever its value.
        ["min on a string field", one({ type: "string", min: 5 }), false],
        ["min null on a string field", one({ type: "string", min: null }), false],
        ["maxLength on an integer field", one({ type: "integer", maxLength: 5 }), false],
        ["values on a boolean field", one({ type: "boolean", values: ["a"] }), false],
        ["items on an object field", one({ type: "object", fields: [], items: { type: "string" } }), false],
        ["fields on an array field", one({ type: "array", items: { type: "string" }, fields: [] }), false],
        ["minItems on an enum field", one({ type: "enum", values: ["a"], minItems: 1 }), false],
        ["pattern on a bigint field", one({ type: "bigint", pattern: "a" }), false],
        ["format on an integer field", one({ type: "integer", format: "geohash" }), false],
        ["minLength on a bigint field", one({ type: "bigint", minLength: 1 }), false],
        ["max on a string field", one({ type: "string", max: 5 }), false],
        ["sentinel on a string field", one({ type: "string", sentinel: "a" }), false],
        ["valueLabels on a string field", one({ type: "string", valueLabels: {} }), false],
        ["maxItems on an object field", one({ type: "object", fields: [], maxItems: 1 }), false],
        // A pattern is never empty.
        ["an empty pattern", one({ type: "string", pattern: "" }), false],
        ["a pattern of one character", one({ type: "string", pattern: "a" }), true],
        // A top-level attribute has its one type, and `description` is not optional.
        ["a clauseId that is a number", { ...rawSpecWith([]), clauseId: 5 }, false],
        ["a title that is a number", { ...rawSpecWith([]), title: 5 }, false],
        ["a spec with no description", { clauseId: "t", version: 1, title: "T", fields: [] }, false],
        ["null stages", rawSpecWith([], null), false],
        ["a stage that is no list of fields", rawSpecWith([], { "1": {} }), false],
        ["an attribute neither side knows", one({ type: "string", note: 5 }), true],
    ];
    it.each(agreed)("%s: accepted %s in BOTH schema and parser", (_name, spec, accepted) => {
        expect(validateAgainstSchema(spec), JSON.stringify(validateAgainstSchema.errors)).toBe(accepted);
        expect(parseClauseSpec(spec).ok).toBe(accepted);
    });

    // What JSON Schema cannot state, and the schema's descriptions say so:
    // the parser refuses, and a validator of the schema accepts.
    it.each([
        ["a sentinel that is not one of the values", one({ type: "enum", values: ["a"], sentinel: "z" })],
        ["a label for a value the enum does not have", one({ type: "enum", values: ["a"], valueLabels: { z: "Z" } })],
        ["a default that is not one of the values", one({ type: "enum", values: ["a"], required: false, default: "z" })],
        ["an integer default above its max", one({ type: "integer", max: 3, required: false, default: 9 })],
        ["a pattern with a lookahead", one({ type: "string", pattern: "^(?=a)a$" })],
        ["a string default past its maxLength", one({ type: "string", maxLength: 2, required: false, default: "abc" })],
        ["a string default its pattern does not match", one({ type: "string", pattern: "^a$", required: false, default: "b" })],
        ["an array default past its maxItems", one({ type: "array", items: { type: "boolean" }, maxItems: 1, required: false, default: [true, true] })],
        ["a bigint default past the uint256 range", one({ type: "bigint", required: false, default: String(2n ** 256n) })],
    ])("%s is refused by the parser alone", (_name, spec) => {
        expect(validateAgainstSchema(spec)).toBe(true);
        expect(parseClauseSpec(spec).ok).toBe(false);
    });

    // The blinding field of a private set: one per private set, of one shape,
    // at the top level of its set, and only where the set holds another
    // private field. The schema and the parser state the same rules.
    const blindingPositives: ReadonlyArray<readonly [string, unknown]> = [
        ["a private set with its blinding field", rawSpecWith([SECRET_FIELD, BLINDING_FIELD])],
        ["a public set beside a private stage set with its blinding field", rawSpecWith([OPEN_FIELD], { "1": [SECRET_FIELD, BLINDING_FIELD] })],
        ["a private object holding a private field, with the set's blinding field", rawSpecWith([{ name: "o", type: "object", required: true, disposition: "private", fields: [SECRET_FIELD] }, BLINDING_FIELD])],
    ];
    it.each(blindingPositives)("accepts (%s) in BOTH schema and parser", (_name, spec) => {
        expect(validateAgainstSchema(spec), JSON.stringify(validateAgainstSchema.errors)).toBe(true);
        expect(parseClauseSpec(spec).ok).toBe(true);
    });
    const blindingNegatives: ReadonlyArray<readonly [string, unknown]> = [
        ["a private set with no blinding field", rawSpecWith([SECRET_FIELD])],
        ["a private set with two blinding fields", rawSpecWith([SECRET_FIELD, BLINDING_FIELD, { ...BLINDING_FIELD, name: "b2" }])],
        ["a blinding field with no other private field", rawSpecWith([BLINDING_FIELD])],
        ["a set that mixes public and private fields", rawSpecWith([OPEN_FIELD, SECRET_FIELD, BLINDING_FIELD])],
        ["a blinding field with a default", rawSpecWith([SECRET_FIELD, { ...BLINDING_FIELD, default: `0x${"11".repeat(32)}` }])],
        ["a blinding field not required", rawSpecWith([SECRET_FIELD, { ...BLINDING_FIELD, required: false }])],
        ["a blinding field of another format", rawSpecWith([SECRET_FIELD, { ...BLINDING_FIELD, format: "bytes-hex" }])],
        ["a blinding field of another type", rawSpecWith([SECRET_FIELD, { ...BLINDING_FIELD, type: "bigint", format: undefined }])],
        ["a public blinding field", rawSpecWith([SECRET_FIELD, { ...BLINDING_FIELD, disposition: "public" }])],
        ["a blinding attribute that is false", rawSpecWith([SECRET_FIELD, BLINDING_FIELD, { ...SECRET_FIELD, name: "s2", blinding: false }])],
        ["a nested blinding field", rawSpecWith([SECRET_FIELD, BLINDING_FIELD, { name: "o", type: "object", required: true, disposition: "private", fields: [BLINDING_FIELD] }])],
        ["a private stage set with no blinding field", rawSpecWith([OPEN_FIELD], { "1": [SECRET_FIELD] })],
        ["a stage set that mixes public and private fields", rawSpecWith([OPEN_FIELD], { "1": [OPEN_FIELD, SECRET_FIELD, BLINDING_FIELD] })],
        // A private field nested in a public one counts its top-level field as private.
        ["a private field nested in a public object, no blinding field", rawSpecWith([{ name: "o", type: "object", required: true, fields: [SECRET_FIELD] }])],
        ["a private field nested in a public object, with a blinding field", rawSpecWith([{ name: "o", type: "object", required: true, fields: [SECRET_FIELD] }, BLINDING_FIELD])],
        ["a private array item in a public array, with a blinding field", rawSpecWith([{ name: "a", type: "array", required: true, items: { type: "string", disposition: "private" } }, BLINDING_FIELD])],
        ["a private field two objects deep in a public object, with a blinding field", rawSpecWith([{ name: "o", type: "object", required: true, fields: [{ name: "p", type: "object", required: true, fields: [SECRET_FIELD] }] }, BLINDING_FIELD])],
    ];
    it.each(blindingNegatives)("rejects (%s) in BOTH schema and parser", (_name, spec) => {
        expect(validateAgainstSchema(JSON.parse(JSON.stringify(spec)))).toBe(false);
        expect(parseClauseSpec(JSON.parse(JSON.stringify(spec))).ok).toBe(false);
    });

    // An enum encodes as uint8, so it names at most 256 values; the schema
    // and the parser hold the same bound.
    const enumOf = (count: number) => rawSpecWith([
        { name: "e", type: "enum", required: true, values: Array.from({ length: count }, (_, i) => `v${i}`) },
    ]);
    it("accepts an enum of 256 values in BOTH schema and parser", () => {
        expect(validateAgainstSchema(enumOf(256)), JSON.stringify(validateAgainstSchema.errors)).toBe(true);
        expect(parseClauseSpec(enumOf(256)).ok).toBe(true);
    });
    it("rejects an enum of 257 values in BOTH schema and parser", () => {
        expect(validateAgainstSchema(enumOf(257))).toBe(false);
        expect(parseClauseSpec(enumOf(257)).ok).toBe(false);
    });

    // Every integer a spec declares is within ±(2^53 − 1), and a length or a
    // count is not negative; the schema and the parser hold the same bounds.
    const safe = Number.MAX_SAFE_INTEGER;
    const integerField = (attrs: Record<string, unknown>) => rawSpecWith([{ name: "n", type: "integer", required: true, ...attrs }]);
    const stringField = (attrs: Record<string, unknown>) => rawSpecWith([{ name: "s", type: "string", required: true, ...attrs }]);
    const arrayField = (attrs: Record<string, unknown>) => rawSpecWith([{ name: "a", type: "array", required: true, items: { type: "string" }, ...attrs }]);
    const integerCases: ReadonlyArray<readonly [string, unknown, boolean]> = [
        ["a version of 2^53 − 1", { ...rawSpecWith([OPEN_FIELD]), version: safe }, true],
        ["a version of 2^53", { ...rawSpecWith([OPEN_FIELD]), version: safe + 1 }, false],
        ["an integer field bounded at ±(2^53 − 1)", integerField({ min: -safe, max: safe }), true],
        ["an integer field whose min is −2^53", integerField({ min: -safe - 1 }), false],
        ["an integer field whose max is 2^53", integerField({ max: safe + 1 }), false],
        ["an integer field whose max is a string", integerField({ max: "10" }), false],
        ["an integer field whose default is 2^53 − 1", integerField({ default: safe }), true],
        ["an integer field whose default is 2^53", integerField({ default: safe + 1 }), false],
        ["an integer field whose default is a string", integerField({ default: "5" }), false],
        ["a string field whose maxLength is 2^53 − 1", stringField({ maxLength: safe }), true],
        ["a string field whose maxLength is 2^53", stringField({ maxLength: safe + 1 }), false],
        ["a string field whose minLength is negative", stringField({ minLength: -1 }), false],
        ["an array field whose maxItems is 2^53", arrayField({ maxItems: safe + 1 }), false],
        ["an array field whose minItems is negative", arrayField({ minItems: -1 }), false],
    ];
    it.each(integerCases)("%s: accepted %s in BOTH schema and parser", (_name, spec, accepted) => {
        expect(validateAgainstSchema(spec), JSON.stringify(validateAgainstSchema.errors)).toBe(accepted);
        expect(parseClauseSpec(spec).ok).toBe(accepted);
    });

    // The empty anchor (`emptyAnchor`): present only as true, and never
    // beside a top-level field's default. The schema and the parser accept
    // and refuse the same specs.
    const ladder = { name: "event", type: "enum", required: true, values: ["a", "b"] };
    const emptyAnchorCases: ReadonlyArray<readonly [string, unknown, boolean]> = [
        ["a ladder that signs the empty anchor", { ...rawSpecWith([ladder]), emptyAnchor: true }, true],
        ["the empty anchor beside a stage set", { ...rawSpecWith([ladder], { "1": [OPEN_FIELD] }), emptyAnchor: true }, true],
        ["the empty anchor beside a stage field's default", { ...rawSpecWith([ladder], { "1": [{ ...OPEN_FIELD, default: "x" }] }), emptyAnchor: true }, true],
        ["emptyAnchor false", { ...rawSpecWith([ladder]), emptyAnchor: false }, false],
        ["a null emptyAnchor", { ...rawSpecWith([ladder]), emptyAnchor: null }, false],
        ["emptyAnchor as the number 1", { ...rawSpecWith([ladder]), emptyAnchor: 1 }, false],
        ["emptyAnchor as a string", { ...rawSpecWith([ladder]), emptyAnchor: "true" }, false],
        ["the empty anchor beside a top-level default", { ...rawSpecWith([{ ...ladder, default: "a" }]), emptyAnchor: true }, false],
    ];
    it.each(emptyAnchorCases)("%s: accepted %s in BOTH schema and parser", (_name, spec, accepted) => {
        expect(validateAgainstSchema(spec), JSON.stringify(validateAgainstSchema.errors)).toBe(accepted);
        const parsed = parseClauseSpec(spec);
        expect(parsed.ok).toBe(accepted);
        // An accepted spec keeps the anchor; a refused one has no spec to read.
        expect(parsed.ok ? parsed.spec.emptyAnchor : undefined).toBe(accepted ? true : undefined);
    });

    // A stage key has one spelling, the decimal of an integer 0..255; the
    // schema and the parser accept the same keys.
    const stageKeys: ReadonlyArray<readonly [string, boolean]> = [
        ...Array.from({ length: 256 }, (_, n) => [String(n), true] as const),
        ...["01", "00", "000", "+1", " 1", "1 ", "1\n", "1.0", "0x1", "-0", "-1", "", "256", "260", "999", "1000", "1e1", "١", "a"]
            .map((key) => [key, false] as const),
    ];
    it.each(stageKeys)("stage key %j: accepted %s in BOTH schema and parser", (key, accepted) => {
        const spec = rawSpecWith([OPEN_FIELD], { [key]: [OPEN_FIELD] });
        expect(validateAgainstSchema(spec), JSON.stringify(validateAgainstSchema.errors)).toBe(accepted);
        expect(parseClauseSpec(spec).ok).toBe(accepted);
    });

    // `block` is presentation metadata the SDK parser does NOT own (see spec.ts) —
    // it is validated by this schema and the frontend's clauseBlockBinding, never by
    // parseClauseSpec. So a malformed block (e.g. missing the required design
    // clause, or a design without its article) is a SCHEMA-level rejection only;
    // the parser is silent on block by design.
    it("rejects a block missing the required design.article at the schema (the parser does not own block)", () => {
        const noDesign = { ...rawSpecWith([]), block: {} };
        expect(validateAgainstSchema(noDesign)).toBe(false);
        const noArticle = { ...rawSpecWith([]), block: { design: {} } };
        expect(validateAgainstSchema(noArticle)).toBe(false);
    });

    it("rejects a catalogueMeasures entry with no source field or no combinator, and takes one it does not know: the set is open", () => {
        const withMeasures = (entry: unknown) => ({
            ...rawSpecWith([]),
            block: { design: { article: "logistics" }, checkout: { catalogueMeasures: { weight: entry } } },
        });
        expect(validateAgainstSchema(withMeasures({ from: "massGrams", combine: "sum" }))).toBe(true);
        expect(validateAgainstSchema(withMeasures({ from: "massGrams", combine: "average" }))).toBe(true);
        expect(validateAgainstSchema(withMeasures({ from: "massGrams", combine: "" }))).toBe(false);
        expect(validateAgainstSchema(withMeasures({ combine: "sum" }))).toBe(false);
    });

    // THE STANDARD (maintainer ruling): the repo's own clause corpus
    // expresses every standard attribute explicitly — zero, empty, or null,
    // never absent. Consumers still treat an absent attribute as its empty
    // value (resolved-empty = absence — a sparser third-party spec surfaces
    // fine); this bar binds OUR specs, so an author reading any of them sees
    // the full attribute set.
    it.each(exampleFiles)("%s expresses every standard attribute (zero/empty/null, never absent)", (file) => {
        const spec = readAuthored("clauses", file);
        for (const key of ["clauseId", "version", "title", "description", "fields", "stages", "block"]) {
            expect(key in spec, `${file}: top-level ${key} must be expressed`).toBe(true);
        }
        // The standard attributes are the published schema's: each part of
        // `block` and each attribute that part declares.
        for (const [part, keys] of Object.entries(BLOCK_PARTS)) {
            expect(part in spec.block, `${file}: block.${part} must be expressed`).toBe(true);
            for (const key of keys) {
                expect(key in spec.block[part], `${file}: block.${part}.${key} must be expressed`).toBe(true);
            }
        }
    });

    // Every attribute the SDK's own reading of `block` (`parseProjectionHints`)
    // reads is one the published schema declares, in the part it reads it
    // from. The reads are recorded as they happen, over every spec of the
    // corpus, so the list is the parser's behavior, never a list typed here.
    it("parseProjectionHints reads only attributes the schema declares, each in its own part", () => {
        const read: Record<string, Set<string>> = {};
        const recording = (part: string, value: unknown): unknown => {
            if (!value || typeof value !== "object" || Array.isArray(value)) return value;
            read[part] ??= new Set();
            return new Proxy(value as Record<string, unknown>, {
                get(target, key) {
                    if (typeof key === "string") read[part]!.add(key);
                    return Reflect.get(target, key);
                },
            });
        };
        for (const file of exampleFiles) {
            const spec = readAuthored("clauses", file);
            const block = Object.fromEntries(Object.entries(spec.block as Record<string, unknown>).map(([part, v]) => [part, recording(part, v)]));
            parseProjectionHints({ ...spec, block });
        }
        expect(Object.keys(read).length, "the corpus exercises the parser").toBeGreaterThan(0);
        for (const [part, keys] of Object.entries(read)) {
            expect(Object.keys(BLOCK_PARTS), `block.${part}`).toContain(part);
            for (const key of keys) expect(BLOCK_PARTS[part], `block.${part}.${key}`).toContain(key);
        }
    });

    const withCheckout = (checkout: unknown) => ({
        ...rawSpecWith([]),
        block: { design: { article: "terms" }, checkout },
    });
    const checkoutCases: ReadonlyArray<readonly [string, unknown, boolean]> = [
        ["a priced-lines mark with its three roles", { pricedLines: { field: "lines", quantity: "q", unitPrice: "p" } }, true],
        ["a null priced-lines mark", { pricedLines: null }, true],
        ["a priced-lines mark without its unit price", { pricedLines: { field: "lines", quantity: "q" } }, false],
        ["a derivation over a field and a catalog measure", { derives: { w: { rule: "r", inputs: { a: { field: "f" }, b: { from: "massGrams", combine: "sum" } } } } }, true],
        ["a derivation with no rule", { derives: { w: { inputs: {} } } }, false],
        ["a derivation input that is both a field and a measure", { derives: { w: { rule: "r", inputs: { a: { field: "f", from: "m", combine: "sum" } } } } }, false],
        ["a derivation input with a combinator this version does not know", { derives: { w: { rule: "r", inputs: { a: { from: "m", combine: "average" } } } } }, true],
        ["a derivation input with an empty combinator", { derives: { w: { rule: "r", inputs: { a: { from: "m", combine: "" } } } } }, false],
        ["a time-window mark naming its start and end", { timeWindow: { start: "fromAt", end: "toAt" } }, true],
        ["a null time-window mark", { timeWindow: null }, true],
        ["a time-window mark without its end", { timeWindow: { start: "fromAt" } }, false],
        ["an endpoints mark naming its origin and destination", { endpoints: { from: "pickup", to: "dropoff" } }, true],
        ["a null endpoints mark", { endpoints: null }, true],
        ["an endpoints mark with an empty destination", { endpoints: { from: "pickup", to: "" } }, false],
        ["a register-link mark naming its URI and its id", { registerLink: { uri: "lookupUrl", id: "badgeNo" } }, true],
        ["a null register-link mark", { registerLink: null }, true],
        ["a register-link mark without its id", { registerLink: { uri: "lookupUrl" } }, false],
        ["a data-sources mark naming a field", { dataSources: "upstreamRuns" }, true],
        ["a null data-sources mark", { dataSources: null }, true],
        ["an empty data-sources mark", { dataSources: "" }, false],
        ["composition fields of the content-field shape", { compositionFields: [{ name: "claim", type: "string", required: true }] }, true],
        ["composition fields that are not an array", { compositionFields: {} }, false],
    ];
    it.each(checkoutCases)("block.checkout with %s: accepted %s at the schema", (_name, checkout, accepted) => {
        expect(validateAgainstSchema(withCheckout(checkout)), JSON.stringify(validateAgainstSchema.errors)).toBe(accepted);
    });

    const withRuntime = (runtime: unknown) => ({
        ...rawSpecWith([]),
        block: { design: { article: "terms" }, runtime },
    });
    const runtimeCases: ReadonlyArray<readonly [string, unknown, boolean]> = [
        ["a modality mark naming a field", { modality: "howServed" }, true],
        ["a null modality mark", { modality: null }, true],
        ["an empty modality mark", { modality: "" }, false],
        ["a ladder mark naming a field", { ladder: "milestone" }, true],
        ["a null ladder mark", { ladder: null }, true],
        ["an empty ladder mark", { ladder: "" }, false],
        ["a jurisdiction mark naming the law alone", { jurisdiction: { law: "governedBy" } }, true],
        ["a jurisdiction mark naming the law, the forum and the language", { jurisdiction: { law: "governedBy", forum: "seat", language: "tongue" } }, true],
        ["a jurisdiction mark without its law", { jurisdiction: { forum: "seat" } }, false],
        ["a document section", { documentPart: "cargo" }, true],
        ["a null document section", { documentPart: null }, true],
        ["a content-digest mark naming its stage and field", { contentDigest: { stage: 2, field: "digest" } }, true],
        ["a content-digest mark whose stage is no stage", { contentDigest: { stage: 256, field: "digest" } }, false],
        ["a content-digest mark without its field", { contentDigest: { stage: 1 } }, false],
    ];
    it.each(runtimeCases)("block.runtime with %s: accepted %s at the schema", (_name, runtime, accepted) => {
        expect(validateAgainstSchema(withRuntime(runtime)), JSON.stringify(validateAgainstSchema.errors)).toBe(accepted);
    });
});
