import { describe, expect, it } from "vitest";
import { fieldCarriesPrivate, fieldSetRuleErrors, parseClauseSpec, parseFieldSpec, type FieldSpec, type SpecParseError } from "../../src/clauses/spec.js";
import { resolveInputFormat } from "../../src/clauses/fieldValue.js";
import { hasLoneSurrogate } from "../../src/types.js";
import { validateContent } from "../../src/clauses/validate.js";
import { narrow } from "../../../test/fixtures/narrow.js";
import { BLINDING_FIELD, SECRET_FIELD, rawSpecWith, OPEN_FIELD } from "../specFixtures.js";
import { word } from "../hex.js";

describe("parseClauseSpec — meta-clause validation", () => {
    it("accepts a minimal valid spec", () => {
        const result = parseClauseSpec({
            clauseId: "test",
            version: 1,
            title: "Test",
            description: "A minimal test spec.",
            fields: [
                { name: "x", type: "string", required: true },
            ],
        });
        expect(result.ok).toBe(true);
    });

    it("rejects a non-object input", () => {
        const result = parseClauseSpec("not an object");
        expect(result.ok).toBe(false);
        expect(narrow(result, "ok", false).errors[0].path).toBe("$");
    });

    it("rejects missing clauseId", () => {
        const result = parseClauseSpec({
            version: 1, title: "T", description: "D", fields: [],
        });
        expect(result.ok).toBe(false);
        expect(narrow(result, "ok", false).errors.some(e => e.path === "$.clauseId")).toBe(true);
    });

    it("rejects unknown field type", () => {
        const result = parseClauseSpec(rawSpecWith([{ name: "x", type: "wat", required: true }]));
        expect(result.ok).toBe(false);
        expect(narrow(result, "ok", false).errors[0].path).toBe("$.fields[0].type");
    });

    it("accepts any string as a format — the axis is OPEN (a closed set would make a third-party clause with a novel format unparseable)", () => {
        const known = parseClauseSpec(rawSpecWith([{ name: "addr", type: "string", required: true, format: "address-hex" }]));
        expect(known.ok).toBe(true);

        const novel = parseClauseSpec(rawSpecWith([{ name: "loc", type: "string", required: true, format: "geohash" }]));
        expect(novel.ok).toBe(true);

        // Only the SHAPE of the declaration is checked.
        const malformed = parseClauseSpec(rawSpecWith([{ name: "x", type: "string", required: true, format: 7 }]));
        expect(malformed.ok).toBe(false);
        const empty = parseClauseSpec(rawSpecWith([{ name: "x", type: "string", required: true, format: "" }]));
        expect(empty.ok).toBe(false);
    });

    it("parses a field disposition and rejects an unknown one", () => {
        const priv = parseClauseSpec(rawSpecWith([{ name: "coords", type: "string", required: true, disposition: "private" }, BLINDING_FIELD]));
        expect(priv.ok).toBe(true);
        expect(narrow(priv, "ok", true).spec.fields[0].disposition).toBe("private");

        // Absent ⇒ carried as undefined; consumers default it to "public".
        const bare = parseClauseSpec(rawSpecWith([{ name: "loc", type: "string", required: true }]));
        expect(bare.ok).toBe(true);
        expect(narrow(bare, "ok", true).spec.fields[0].disposition).toBeUndefined();

        const bad = parseClauseSpec(rawSpecWith([{ name: "x", type: "string", required: true, disposition: "secret" }]));
        expect(bad.ok).toBe(false);
        expect(narrow(bad, "ok", false).errors[0].path).toBe("$.fields[0].disposition");
    });

    it("parses formatFromField (value-driven input format) and rejects a non-string", () => {
        const ok = parseClauseSpec(rawSpecWith([{ name: "origin", type: "string", required: true, formatFromField: "geocodeStandard" }]));
        expect(ok.ok).toBe(true);
        const f = narrow(ok, "ok", true).spec.fields[0];
        expect(f.type === "string" && f.formatFromField).toBe("geocodeStandard");

        const bad = parseClauseSpec(rawSpecWith([{ name: "x", type: "string", required: true, formatFromField: "" }]));
        expect(bad.ok).toBe(false);
        expect(narrow(bad, "ok", false).errors[0].path).toBe("$.fields[0].formatFromField");
    });

    it("recursively parses array.items", () => {
        const result = parseClauseSpec(rawSpecWith([{
                name: "tags", type: "array", required: true,
                items: { type: "string", name: "*", required: true },
            }]));
        expect(result.ok && result.spec.fields[0]).toEqual({
            name: "tags", required: true, type: "array", items: { name: "*", required: true, type: "string" },
        });
        // A malformed item spec is refused at its own path: the parser reads it.
        const bad = parseClauseSpec(rawSpecWith([{ name: "tags", type: "array", required: true, items: { type: "nonsense", name: "*", required: true } }]));
        expect(!bad.ok && bad.errors.map((e) => e.path)).toEqual(["$.fields[0].items.type"]);
    });

    it("recursively parses object.fields", () => {
        const result = parseClauseSpec(rawSpecWith([{
                name: "loc", type: "object", required: true,
                fields: [
                    { name: "lat", type: "integer", required: true },
                    { name: "lon", type: "integer", required: true },
                ],
            }]));
        expect(result.ok && result.spec.fields[0]).toEqual({
            name: "loc", required: true, type: "object", fields: [
                { name: "lat", required: true, type: "integer" },
                { name: "lon", required: true, type: "integer" },
            ],
        });
        const bad = parseClauseSpec(rawSpecWith([{ name: "loc", type: "object", required: true, fields: [{ name: "lat", type: "nonsense", required: true }] }]));
        expect(!bad.ok && bad.errors.map((e) => e.path)).toEqual(["$.fields[0].fields[0].type"]);
    });

    it("validates enum requires non-empty values array", () => {
        const result = parseClauseSpec(rawSpecWith([{ name: "x", type: "enum", required: true, values: [] }]));
        expect(!result.ok && result.errors).toEqual([{ path: "$.fields[0].values", message: "enum requires a non-empty values array" }]);
    });

    it("rejects an enum past the uint8 encode ceiling AT PARSE TIME — never after first-write-wins registration", () => {
        const values = Array.from({ length: 257 }, (_, i) => `v${i}`);
        const result = parseClauseSpec(rawSpecWith([{ name: "x", type: "enum", required: true, values }]));
        expect(result.ok).toBe(false);
        expect(narrow(result, "ok", false).errors[0].message).toMatch(/256/);
        // Exactly 256 still parses — the full uint8 range is legitimate.
        const atCap = parseClauseSpec(rawSpecWith([{ name: "x", type: "enum", required: true, values: values.slice(0, 256) }]));
        expect(atCap.ok).toBe(true);
    });

    it("parses stage overrides", () => {
        const result = parseClauseSpec(rawSpecWith([{ name: "x", type: "string", required: true }], {
                1: [{ name: "x", type: "string", required: true },
                    { name: "extra", type: "boolean", required: false }],
            }));
        expect(result.ok).toBe(true);
        expect(narrow(result, "ok", true).spec.stages?.[1].length).toBe(2);
    });

    it("rejects bigint min/max as a number (must be string)", () => {
        const result = parseClauseSpec(rawSpecWith([{ name: "amount", type: "bigint", required: true, min: 0 }]));
        expect(!result.ok && result.errors).toEqual([{ path: "$.fields[0].min", message: "min must be a decimal string for bigint" }]);
    });

    it("rejects invalid regex pattern", () => {
        const result = parseClauseSpec(rawSpecWith([{ name: "x", type: "string", required: true, pattern: "(unclosed" }]));
        expect(!result.ok && result.errors).toEqual([{ path: "$.fields[0].pattern", message: "pattern must be written in the portable core" }]);
    });

    // NOTE: the `block` slice (designer/runtime composition metadata) is
    // frontend-owned presentation, not part of the SDK's spec surface —
    // parseClauseSpec ignores it. Its parser (`parseBlockBinding`) and tests
    // live in the frontend: frontend/lib/shared/clauseBlockBinding.ts +
    // frontend/tests/lib/clauseBlockBinding.test.ts.
    it("ignores the block slice (frontend-owned) without failing", () => {
        const result = parseClauseSpec({ ...rawSpecWith([{ name: "x", type: "string", required: true }]), block: { design: { article: "logistics", nestsUnder: null, fills: [], composes: null } } });
        expect(result.ok).toBe(true);
        expect("block" in narrow(result, "ok", true).spec).toBe(false);
    });

    // The generic build encoder fills absent optional input from FieldSpec
    // `default` — round-trip it and reject shape mismatches.
    it("preserves a type-matching field default through the parse", () => {
        const result = parseClauseSpec(rawSpecWith([
                { name: "scope", type: "integer", min: 1, max: 3, required: false, default: 1 },
                { name: "coordination", type: "array", required: false, default: ["a"], items: { type: "enum", values: ["a", "b"] } },
            ]));
        expect(result.ok).toBe(true);
        const { fields } = narrow(result, "ok", true).spec;
        expect(fields[0].default).toBe(1);
        expect(fields[1].default).toEqual(["a"]);
    });

    it("rejects a default that violates the field's type or constraints", () => {
        for (const field of [
            { name: "scope", type: "integer", min: 1, required: false, default: 0 },
            { name: "court", type: "enum", values: ["a", "b"], required: false, default: "c" },
            { name: "obj", type: "object", fields: [], required: false, default: "x" },
        ]) {
            const result = parseClauseSpec(rawSpecWith([field]));
            expect(result.ok, `default on ${field.name} must be rejected`).toBe(false);
        }
    });

    // Enum `sentinel` names the ABI position-as-index placeholder — a member
    // value that is never valid input. The spec here is a test spec: no
    // reference clause declares a sentinel, and every klerosCourt value
    // (`general` among them) names a real Kleros court.
    it("preserves an enum sentinel and rejects a non-member sentinel", () => {
        const ok = parseClauseSpec(rawSpecWith([{ name: "court", type: "enum", values: ["none", "a"], sentinel: "none", required: true }]));
        expect(ok.ok).toBe(true);
        const f = narrow(ok, "ok", true).spec.fields[0];
        expect(f.type === "enum" && f.sentinel).toBe("none");

        const bad = parseClauseSpec(rawSpecWith([{ name: "court", type: "enum", values: ["a"], sentinel: "zzz", required: true }]));
        expect(bad.ok).toBe(false);
    });

    it("rejects a default equal to the enum sentinel", () => {
        const result = parseClauseSpec(rawSpecWith([{ name: "court", type: "enum", values: ["none", "a"], sentinel: "none", default: "none", required: false }]));
        expect(!result.ok && result.errors.map((e) => e.path)).toEqual(["$.fields[0].default"]);
    });

    it("holds a bigint default to the field's min and max, at each bound", () => {
        const withDefault = (d: string) => parseClauseSpec(rawSpecWith([{ name: "n", type: "bigint", required: false, min: "1", max: "3", default: d }]));
        expect(withDefault("1").ok).toBe(true);
        expect(withDefault("3").ok).toBe(true);
        for (const d of ["0", "4", "9"]) {
            const result = withDefault(d);
            expect(!result.ok && result.errors.map((e) => e.path), d).toEqual(["$.fields[0].default"]);
        }
    });

    it("holds a string, an array and an unbounded bigint default to their bounds, at each bound", () => {
        const word = 2n ** 256n;
        const cases: [Record<string, unknown>, unknown[], unknown[]][] = [
            [{ type: "string", minLength: 1, maxLength: 3 }, ["a", "abc"], ["", "abcd"]],
            [{ type: "string", pattern: "^[a-z]+$" }, ["abc"], ["", "ABC", "\u00e9"]],
            [{ type: "array", items: { type: "string", maxLength: 1 }, minItems: 1, maxItems: 2 }, [["a"], ["a", "b"]], [[], ["a", "b", "c"], ["ab"]]],
            [{ type: "bigint" }, [String(word - 1n)], [String(word)]],
        ];
        for (const [field, within, past] of cases) {
            const pathsOf = (d: unknown) => {
                const result = parseClauseSpec(rawSpecWith([{ name: "v", required: false, ...field, default: d }]));
                return result.ok ? [] : result.errors.map((e) => e.path);
            };
            for (const d of within) expect(pathsOf(d), JSON.stringify(d)).toEqual([]);
            for (const d of past) expect(pathsOf(d), JSON.stringify(d)).toEqual(["$.fields[0].default"]);
        }
    });

    // A default fills the content the parties sign, so a default the sign gate
    // refuses as content makes an order nobody can sign.
    const STANDARD = { name: "std", type: "enum", values: ["geohash", "plus-code"], required: false };
    it.each([
        ["a format the value is not written in", [{ type: "string", format: "bytes32-hex" }], "abc", word(1)],
        ["a public geohash finer than six characters", [{ type: "string", format: "geohash" }], "dr5regw", "dr5reg"],
        ["a geohash finer than six characters in a public list", [{ type: "array", items: { type: "string", format: "geohash" } }], ["dr5regw"], ["dr5reg"]],
        ["a geohash finer than its standard, which a sibling's default names", [{ type: "string", formatFromField: "std" }, { ...STANDARD, default: "geohash" }], "dr5regw", "dr5reg"],
        ["a value its pattern does not run on", [{ type: "string", pattern: "^.+$" }], "\u00e9", "e"],
    ])("holds a default to the rules of the content it fills: %s", (_name, [field, ...siblings], refused, taken) => {
        const withDefault = (d: unknown) => rawSpecWith([{ name: "v", required: false, ...field, default: d }, ...siblings]);
        const result = parseClauseSpec(withDefault(refused));
        expect(!result.ok && result.errors.map((e) => e.path)).toEqual(["$.fields[0].default"]);
        const parsed = parseClauseSpec(withDefault(taken));
        expect(parsed.ok && validateContent({ v: taken }, parsed.spec)).toEqual({ ok: true });
    });

    it("leaves a fine location default alone where the sibling's default names a standard with no cap, whatever the field's own format", () => {
        const fields = [{ name: "v", type: "string", format: "geohash", formatFromField: "std", required: false, default: "dr5regw" }, { ...STANDARD, default: "plus-code" }];
        expect(parseClauseSpec(rawSpecWith(fields)).ok).toBe(true);
    });

    it("rejects a signed bigint default, which no bigint value may be", () => {
        const result = parseClauseSpec(rawSpecWith([{ name: "n", type: "bigint", required: false, default: "-5" }]));
        expect(!result.ok && result.errors.map((e) => e.path)).toEqual(["$.fields[0].default"]);
    });

    it("keeps the label of an enum value named __proto__", () => {
        const raw = JSON.parse('[{"name":"c","type":"enum","required":true,"values":["__proto__","a"],"valueLabels":{"__proto__":"Proto","a":"A"}}]');
        const result = parseClauseSpec(rawSpecWith(raw));
        expect(result.ok).toBe(true);
        const f = result.ok && result.spec.fields[0];
        const labels = f && f.type === "enum" ? f.valueLabels! : {};
        expect(Object.entries(labels)).toEqual([["__proto__", "Proto"], ["a", "A"]]);
        expect(Object.getPrototypeOf(labels)).toBe(Object.prototype);
    });

    it("rejects an adversarially deep-nested field spec instead of overflowing the stack", () => {
        // A permissionlessly-registered spec nested thousands deep must parse-reject
        // (bounded), never RangeError. Build ~5000-deep object.fields.
        let leaf: Record<string, unknown> = { name: "leaf", type: "string", required: true };
        for (let i = 0; i < 5000; i++) {
            leaf = { name: `n${i}`, type: "object", required: true, fields: [leaf] };
        }
        const result = parseClauseSpec({
            clauseId: "deep", version: 1, title: "Deep", description: "Adversarial nesting.",
            fields: [leaf],
        });
        // Refused at the first field past the bound: the top field is depth 0, so
        // the refusal path names 18 nested fields, and nothing deeper is read.
        expect(!result.ok && result.errors).toEqual([{
            path: "$" + ".fields[0]".repeat(18),
            message: "field nesting exceeds the maximum depth of 16",
        }]);
    });

    it("accepts a field nested exactly to the bound, sixteen below the top", () => {
        let leaf: Record<string, unknown> = { name: "leaf", type: "string", required: true };
        for (let i = 0; i < 16; i++) {
            leaf = { name: `n${i}`, type: "object", required: true, fields: [leaf] };
        }
        const result = parseClauseSpec({
            clauseId: "deep", version: 1, title: "Deep", description: "At the bound.",
            fields: [leaf],
        });
        expect(result.ok).toBe(true);
    });

    it("rejects a clause that mixes public and private field dispositions", () => {
        const result = parseClauseSpec({
            clauseId: "figaro-mixed", version: 1, title: "M", description: "D",
            fields: [
                { name: "open", required: false, type: "string", disposition: "public" },
                { name: "secret", required: false, type: "string", disposition: "private" },
            ],
        });
        expect(result.ok).toBe(false);
        expect(narrow(result, "ok", false).errors.some((e) => e.path === "$.fields" && /mix public and private/.test(e.message))).toBe(true);
    });

    it("accepts an all-private clause (homogeneous disposition)", () => {
        const result = parseClauseSpec({
            clauseId: "figaro-private-only", version: 1, title: "P", description: "D",
            fields: [{ name: "secret", required: false, type: "string", disposition: "private" }, BLINDING_FIELD],
        });
        expect(result.ok).toBe(true);
    });

});

/** The blinding field a private set declares: the shape rule R1 names. */


const refusedAt = (raw: unknown, path: string, message: RegExp): void => {
    const result = parseClauseSpec(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) {
        expect(
            result.errors.some((e) => e.path === path && message.test(e.message)),
            JSON.stringify(result.errors),
        ).toBe(true);
    }
};

describe("parseClauseSpec — the blinding field of a private set", () => {
    it("parses a private set that declares exactly one blinding field, and keeps the attribute", () => {
        const result = parseClauseSpec(rawSpecWith([SECRET_FIELD, BLINDING_FIELD]));
        expect(result.ok).toBe(true);
        const { fields } = narrow(result, "ok", true).spec;
        expect(fields.find((f) => f.name === "blinding")?.blinding).toBe(true);
        expect(fields.find((f) => f.name === "secret")?.blinding).toBeUndefined();
    });

    it("refuses a private set that declares no blinding field", () => {
        refusedAt(rawSpecWith([SECRET_FIELD]), "$.fields", /exactly one blinding field/);
    });

    it("refuses a private set that declares two blinding fields", () => {
        refusedAt(rawSpecWith([SECRET_FIELD, BLINDING_FIELD, { ...BLINDING_FIELD, name: "blinding2" }]), "$.fields", /exactly one blinding field/);
    });

    it("refuses a blinding field in a set that declares no other private field", () => {
        refusedAt(rawSpecWith([BLINDING_FIELD]), "$.fields", /no private field/);
        refusedAt(rawSpecWith([OPEN_FIELD, BLINDING_FIELD]), "$.fields", /no private field/);
        refusedAt(rawSpecWith([OPEN_FIELD, BLINDING_FIELD]), "$.fields", /mix public and private/);
    });

    it("refuses a blinding field with a default, not required, or of another type, format or disposition", () => {
        const cases: [Record<string, unknown>, string][] = [
            [{ ...BLINDING_FIELD, default: `0x${"11".repeat(32)}` }, "default"],
            [{ ...BLINDING_FIELD, required: false }, "required"],
            [{ name: "blinding", type: "bigint", required: true, disposition: "private", blinding: true }, "type"],
            [{ ...BLINDING_FIELD, format: "bytes-hex" }, "format"],
            [{ name: "blinding", type: "string", required: true, disposition: "private", blinding: true }, "format"],
            [{ ...BLINDING_FIELD, disposition: "public" }, "disposition"],
            [{ ...BLINDING_FIELD, disposition: undefined }, "disposition"],
        ];
        for (const [field, key] of cases) {
            refusedAt(rawSpecWith([SECRET_FIELD, field]), `$.fields[1].${key}`, /blinding field/);
        }
    });

    it("refuses a blinding attribute that is not true", () => {
        refusedAt(rawSpecWith([SECRET_FIELD, BLINDING_FIELD, { ...OPEN_FIELD, name: "x", disposition: "private", blinding: false }]), "$.fields[2].blinding", /true/);
        refusedAt(rawSpecWith([SECRET_FIELD, { ...BLINDING_FIELD, blinding: "yes" }]), "$.fields[1].blinding", /true/);
    });

    it("refuses a blinding field nested below the top level of its set", () => {
        const nested = { name: "inner", type: "object", required: true, disposition: "private", fields: [BLINDING_FIELD] };
        refusedAt(rawSpecWith([SECRET_FIELD, BLINDING_FIELD, nested]), "$.fields[2].fields[0].blinding", /top-level field/);
        const item = { name: "list", type: "array", required: true, disposition: "private", items: { ...BLINDING_FIELD } };
        refusedAt(rawSpecWith([SECRET_FIELD, BLINDING_FIELD, item]), "$.fields[2].items.blinding", /top-level field/);
    });

    it("refuses a private stage set that declares no blinding field, and parses one that declares it", () => {
        refusedAt(rawSpecWith([OPEN_FIELD], { "1": [SECRET_FIELD] }), "$.stages.1", /exactly one blinding field/);
        const ok = parseClauseSpec(rawSpecWith([OPEN_FIELD], { "1": [SECRET_FIELD, BLINDING_FIELD] }));
        expect(ok.ok).toBe(true);
        expect(narrow(ok, "ok", true).spec.stages?.[1]?.some((f) => f.blinding === true)).toBe(true);
    });

    it("refuses a stage set that mixes public and private fields, as it refuses the top-level set", () => {
        refusedAt(rawSpecWith([OPEN_FIELD], { "2": [OPEN_FIELD, SECRET_FIELD, BLINDING_FIELD] }), "$.stages.2", /mix public and private/);
    });

    it("refuses a blinding field in a public stage set", () => {
        refusedAt(rawSpecWith([OPEN_FIELD], { "1": [BLINDING_FIELD] }), "$.stages.1", /no private field/);
    });

    it("parses a public spec unchanged: no field gains a blinding attribute", () => {
        const raw = rawSpecWith([OPEN_FIELD, { name: "n", type: "integer", required: false }], { "1": [OPEN_FIELD] });
        const result = parseClauseSpec(raw);
        expect(result.ok).toBe(true);
        const { spec } = narrow(result, "ok", true);
        expect(spec.fields).toEqual(raw.fields);
        expect(spec.stages?.[1]).toEqual([OPEN_FIELD]);
    });
});

// A strict JSON reader in another language (Rust's serde_json, for one)
// refuses a lone UTF-16 surrogate; JSON.parse keeps one, and `canonicalize`
// writes it back into the bytes the clause key hashes. The SDK refuses such
// a spec at parse, so no clause it reads is one such a reader cannot read.
describe("parseClauseSpec — a lone UTF-16 surrogate in the spec's own JSON", () => {
    const text = (title: string, description: string, label: string) =>
        `{"clauseId":"t","version":1,"title":"${title}","description":"${description}",`
        + `"fields":[{"name":"x","type":"string","required":true,"label":"${label}"}]}`;

    it("refuses one in the title, the description or a field's label, as JSON.parse reads it", () => {
        for (const [raw, path] of [
            [text("\\ud800", "D", "L"), "$.title"],
            [text("T", "a\\udfffb", "L"), "$.description"],
            [text("T", "D", "\\udc00\\ud800"), "$.fields[0].label"],
            [text("T", "D", "\\ud83d"), "$.fields[0].label"],
        ] as const) {
            const result = parseClauseSpec(JSON.parse(raw));
            expect(result.ok, raw).toBe(false);
            expect(narrow(result, "ok", false).errors).toEqual([{ path, message: "string holds a lone UTF-16 surrogate" }]);
        }
    });

    it("refuses one in an unknown attribute and in a key, since both enter the clause key", () => {
        const unknown = parseClauseSpec(JSON.parse('{"clauseId":"t","version":1,"title":"T","description":"D","fields":[],"x-note":["\\ud800"]}'));
        expect(unknown.ok).toBe(false);
        expect(narrow(unknown, "ok", false).errors).toEqual([{ path: "$.x-note[0]", message: "string holds a lone UTF-16 surrogate" }]);
        const key = parseClauseSpec(JSON.parse('{"clauseId":"t","version":1,"title":"T","description":"D","fields":[],"x-note":{"\\ud800":1}}'));
        expect(key.ok).toBe(false);
        expect(narrow(key, "ok", false).errors).toEqual([{ path: "$.x-note", message: "a key holds a lone UTF-16 surrogate" }]);
    });

    it.each([
        ["in a top-level key", '"\\ud800":1', "$", "a key holds"],
        ["in an attribute whose name sorts before `block`", '"a-note":"\\ud800"', "$.a-note", "string holds"],
        ["in an attribute after `block`", '"block":{},"x-note":"\\ud800"', "$.x-note", "string holds"],
    ])("refuses one %s", (_name, attributes, path, said) => {
        const result = parseClauseSpec({ ...rawSpecWith([]), ...JSON.parse(`{${attributes}}`) });
        expect(!result.ok && result.errors).toEqual([{ path, message: `${said} a lone UTF-16 surrogate` }]);
    });

    it("accepts a surrogate pair, and leaves `block`, which no key or witness carries, to its own reader", () => {
        expect(parseClauseSpec(JSON.parse(text("\\ud83d\\ude9a", "🚚", "L"))).ok).toBe(true);
        const withBlock = JSON.parse('{"clauseId":"t","version":1,"title":"T","description":"D","fields":[],"block":{"design":{"note":"\\ud800"}}}');
        expect(parseClauseSpec(withBlock).ok).toBe(true);
    });
});

describe("hasLoneSurrogate", () => {
    it.each([
        ["an empty string", ""],
        ["the last code unit below the surrogates", "\ud7ff"],
        ["the first code unit above the surrogates", "\ue000"],
        ["a fullwidth comma", "\uff0c"],
        ["a variation selector", "\ufe0f"],
        ["the first pair", "\ud800\udc00"],
        ["the last pair", "\udbff\udfff"],
        ["a character outside the basic plane, U+1F400", "\ud83d\udc00"],
        ["a skin-tone modifier, U+1F3FF", "\ud83c\udfff"],
        ["two pairs with text between them", "a\ud83d\udc00b\ud83c\udfffc"],
    ])("finds none in %s", (_name, value) => {
        expect(hasLoneSurrogate(value)).toBe(false);
    });

    it.each([
        ["a high half followed by a letter", "\ud800x"],
        ["a high half followed by the first unit above the surrogates", "\ud800\ue000"],
        ["a high half followed by the last unit below the surrogates", "\ud800\ud7ff"],
        ["a high half at the end", "x\ud800"],
        ["the last high half at the end", "\udbff"],
        ["two low halves", "\udc00\udc00"],
        ["two low halves, the first one higher", "\udc01\udc00"],
        ["the last low half alone", "\udfff"],
        ["a high half before a whole pair", "\ud800\ud800\udc00"],
        ["a whole pair before a low half", "\ud800\udc00\udc00"],
    ])("finds one in %s", (_name, value) => {
        expect(hasLoneSurrogate(value)).toBe(true);
    });
});

describe("parseFieldSpec, called on one field", () => {
    const parse = (raw: unknown) => {
        const errors: SpecParseError[] = [];
        return { field: parseFieldSpec(raw, "$.f", errors), errors };
    };

    it("returns a field whole, with every attribute its type reads", () => {
        expect(parse({
            name: "s", type: "string", required: false, description: "d", label: "L", disposition: "public",
            format: "geohash", formatFromField: "std", minLength: 1, maxLength: 9, pattern: "^[a-z]+$", default: "dr",
        }).field).toEqual({
            name: "s", type: "string", required: false, description: "d", label: "L", disposition: "public",
            format: "geohash", formatFromField: "std", minLength: 1, maxLength: 9, pattern: "^[a-z]+$", default: "dr",
        });
        expect(parse({ name: "n", type: "integer", required: true, label: "N", min: -1, max: 5, default: 0 }).field)
            .toEqual({ name: "n", type: "integer", required: true, label: "N", min: -1, max: 5, default: 0 });
        expect(parse({ name: "b", type: "bigint", required: true, label: "B", min: "0", max: "9", default: "3" }).field)
            .toEqual({ name: "b", type: "bigint", required: true, label: "B", min: "0", max: "9", default: "3" });
        expect(parse({ name: "e", type: "enum", required: true, label: "E", values: ["none", "a"], sentinel: "none", valueLabels: { a: "A" }, default: "a" }).field)
            .toEqual({ name: "e", type: "enum", required: true, label: "E", values: ["none", "a"], sentinel: "none", valueLabels: { a: "A" }, default: "a" });
        expect(parse({ name: "l", type: "array", required: true, label: "Ls", items: { type: "string", label: "one" }, minItems: 1, maxItems: 3 }).field)
            .toEqual({ name: "l", type: "array", required: true, label: "Ls", items: { name: "*", type: "string", required: true, label: "one" }, minItems: 1, maxItems: 3 });
        expect(parse({ name: "o", type: "object", required: true, label: "O", fields: [{ name: "x", type: "boolean", required: false, label: "X", default: true }] }).field)
            .toEqual({ name: "o", type: "object", required: true, label: "O", fields: [{ name: "x", type: "boolean", required: false, label: "X", default: true }] });
    });

    // The attribute, a field that carries it badly, and the path of the one error.
    it.each([
        ["no object", 5, "$.f"],
        ["a null field", null, "$.f"],
        ["a list for a field", [], "$.f"],
        ["a field with no name", { type: "string", required: true }, "$.f.name"],
        ["a name that is a number", { name: 5, type: "string", required: true }, "$.f.name"],
        ["a null description", { name: "v", type: "string", required: true, description: null }, "$.f.description"],
        ["a null label", { name: "v", type: "string", required: true, label: null }, "$.f.label"],
        ["a null disposition", { name: "v", type: "string", required: true, disposition: null }, "$.f.disposition"],
        ["a null blinding", { name: "v", type: "string", required: true, blinding: null }, "$.f.blinding"],
        ["a blinding of false", { name: "v", type: "string", required: true, blinding: false }, "$.f.blinding"],
        ["a blinding of 1", { name: "v", type: "string", required: true, blinding: 1 }, "$.f.blinding"],
        ["a blinding field that is not required", { ...BLINDING_FIELD, required: false }, "$.f.required"],
        ["a null format", { name: "v", type: "string", required: true, format: null }, "$.f.format"],
        ["a null formatFromField", { name: "v", type: "string", required: true, formatFromField: null }, "$.f.formatFromField"],
        ["a null minLength", { name: "v", type: "string", required: true, minLength: null }, "$.f.minLength"],
        ["a negative maxLength", { name: "v", type: "string", required: true, maxLength: -1 }, "$.f.maxLength"],
        ["a maxLength with a fraction", { name: "v", type: "string", required: true, maxLength: 1.5 }, "$.f.maxLength"],
        ["a null pattern", { name: "v", type: "string", required: true, pattern: null }, "$.f.pattern"],
        ["a null min on an integer", { name: "v", type: "integer", required: true, min: null }, "$.f.min"],
        ["a max with a fraction on an integer", { name: "v", type: "integer", required: true, max: 1.5 }, "$.f.max"],
        ["a null max on a bigint", { name: "v", type: "bigint", required: true, max: null }, "$.f.max"],
        ["a min that is no number on a bigint", { name: "v", type: "bigint", required: true, min: "x" }, "$.f.min"],
        ["an enum whose values are no list", { name: "v", type: "enum", required: true, values: "a" }, "$.f.values"],
        ["an enum value that is no string", { name: "v", type: "enum", required: true, values: ["a", 5] }, "$.f.values[1]"],
        ["an undefined enum value", { name: "v", type: "enum", required: true, values: ["a", undefined] }, "$.f.values[1]"],
        ["a null sentinel", { name: "v", type: "enum", required: true, values: ["a"], sentinel: null }, "$.f.sentinel"],
        ["null valueLabels", { name: "v", type: "enum", required: true, values: ["a"], valueLabels: null }, "$.f.valueLabels"],
        ["a label that is no string", { name: "v", type: "enum", required: true, values: ["a"], valueLabels: { a: 5 } }, "$.f.valueLabels.a"],
        ["an undefined label", { name: "v", type: "enum", required: true, values: ["a"], valueLabels: { a: undefined } }, "$.f.valueLabels.a"],
        ["null items", { name: "v", type: "array", required: true, items: null }, "$.f.items"],
        ["items with no type", { name: "v", type: "array", required: true, items: {} }, "$.f.items.type"],
        ["a null minItems", { name: "v", type: "array", required: true, items: { type: "string" }, minItems: null }, "$.f.minItems"],
        ["an object whose fields are no list", { name: "v", type: "object", required: true, fields: {} }, "$.f.fields"],
        ["a null default", { name: "v", type: "string", required: false, default: null }, "$.f.default"],
    ])("returns null for %s, with one error at its path", (_name, raw, path) => {
        const { field, errors } = parse(raw);
        expect(field).toBeNull();
        expect(errors.map((e) => e.path)).toEqual([path]);
    });

    it("returns null for an object that holds a malformed field", () => {
        const { field, errors } = parse({ name: "o", type: "object", required: true, fields: [{ name: "x", type: "boolean", required: true }, { name: "", type: "boolean", required: true }] });
        expect(field).toBeNull();
        expect(errors.map((e) => e.path)).toEqual(["$.f.fields[1].name"]);
    });
});

describe("parseClauseSpec — each error of a spec, and no other", () => {
    // The document, and the path of each error.
    it.each([
        ["each stage that is no stage or no list of fields", rawSpecWith([], { a: [], 1: 5, b: [], 2: 5 }), ["$.stages.1", "$.stages.2", "$.stages.a", "$.stages.b"]],
        ["a malformed emptyAnchor alone, beside a default", { ...rawSpecWith([{ ...OPEN_FIELD, default: "x" }]), emptyAnchor: 1 }, ["$.emptyAnchor"]],
        ["a null default once for its shape and once for the empty anchor", { ...rawSpecWith([{ ...OPEN_FIELD, default: null }]), emptyAnchor: true }, ["$.fields[0].default", "$.fields[0].default"]],
    ])("names %s", (_name, raw, paths) => {
        const result = parseClauseSpec(raw);
        expect(!result.ok && result.errors.map((e) => e.path)).toEqual(paths);
    });

    it("reads a spec built in code with `stages: undefined` as one with no stages", () => {
        const result = parseClauseSpec({ ...rawSpecWith([OPEN_FIELD]), stages: undefined });
        expect(result.ok && result.spec).toEqual(rawSpecWith([OPEN_FIELD]));
    });
});

describe("fieldCarriesPrivate", () => {
    it("answers false for a public field, and true for a private one", () => {
        expect(fieldCarriesPrivate(OPEN_FIELD)).toBe(false);
        expect(fieldCarriesPrivate(SECRET_FIELD)).toBe(true);
    });
});

describe("fieldSetRuleErrors over a set built by hand", () => {
    const secret: FieldSpec = SECRET_FIELD;
    const blinding: FieldSpec = { name: "blinding", type: "string", required: true, disposition: "private", format: "bytes32-hex", blinding: true };

    it("names each broken rule of a blinding field's shape at the field's own path", () => {
        expect(fieldSetRuleErrors([secret, blinding], "$.fields")).toEqual([]);
        const paths = (change: Partial<FieldSpec>) => fieldSetRuleErrors([secret, { ...blinding, ...change } as FieldSpec], "$.fields").map((e) => e.path);
        expect(paths({ default: word(0) })).toEqual(["$.fields[1].default"]);
        expect(paths({ required: false })).toEqual(["$.fields[1].required"]);
        expect(paths({ format: "address-hex" })).toEqual(["$.fields[1].format"]);
        expect(paths({ type: "boolean" } as Partial<FieldSpec>)).toEqual(["$.fields[1].type"]);
    });
});

describe("resolveInputFormat", () => {
    const std = (change: Partial<FieldSpec> = {}): FieldSpec => ({ name: "std", type: "string", required: false, ...change } as FieldSpec);
    const code: FieldSpec = { name: "code", type: "string", required: true, format: "geohash", formatFromField: "std" };
    const before: FieldSpec = { name: "before", type: "string", required: false, default: "s2" };
    const after: FieldSpec = { name: "after", type: "string", required: false, default: "olc" };

    it("takes the sibling's value, then the sibling's default, then the field's own format", () => {
        const siblings = [before, std({ default: "h3" }), after, code];
        expect(resolveInputFormat(code, siblings, { std: "olc" })).toBe("olc");
        expect(resolveInputFormat(code, siblings, {})).toBe("h3");
        expect(resolveInputFormat(code, siblings, undefined)).toBe("h3");
        expect(resolveInputFormat(code, [before, std(), after, code], {})).toBe("geohash");
        expect(resolveInputFormat(code, [before, after, code], {})).toBe("geohash");
    });

    it("passes over a sibling's value or default that is empty or no string", () => {
        const siblings = [before, std({ default: "h3" }), after, code];
        expect(resolveInputFormat(code, siblings, { std: "" })).toBe("h3");
        expect(resolveInputFormat(code, siblings, { std: 5 })).toBe("h3");
        expect(resolveInputFormat(code, [before, std({ default: "" }), after, code], {})).toBe("geohash");
        expect(resolveInputFormat(code, [before, { name: "std", type: "array", required: false, items: { name: "*", type: "string", required: true }, default: ["h3"] }, after, code], {})).toBe("geohash");
    });

    it("reads the first field of the sibling's name, and only a value the content holds as its own", () => {
        expect(resolveInputFormat(code, [std({ default: "h3" }), std({ default: "s2" }), code], {})).toBe("h3");
        expect(resolveInputFormat({ ...code, formatFromField: "constructor" } as FieldSpec, [code], {})).toBe("geohash");
    });

    it("gives the static format of a field that names no sibling, and none for a field that is no string", () => {
        expect(resolveInputFormat({ name: "c", type: "string", required: true, format: "h3" }, [], { std: "olc" })).toBe("h3");
        expect(resolveInputFormat({ name: "c", type: "string", required: true, format: "h3" }, [], { undefined: "olc" })).toBe("h3");
        expect(resolveInputFormat({ name: "c", type: "string", required: true }, [], {})).toBeUndefined();
        expect(resolveInputFormat({ name: "n", type: "integer", required: true }, [], {})).toBeUndefined();
    });
});
