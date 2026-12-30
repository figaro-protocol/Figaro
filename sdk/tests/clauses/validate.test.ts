import { describe, expect, it } from "vitest";
import { validateContent, validateSignedContent } from "../../src/clauses/validate.js";
import { narrow } from "../../../test/fixtures/narrow.js";
import { BLINDING_FIELD, parsedSpecWith } from "../specFixtures.js";

/** The blinding field a private set declares (`parseClauseSpec`), and a value for it. */
const BLINDING_VALUE = `0x${"5a".repeat(32)}`;

/** A spec of one required field `v`, built in code, whose rule `key` is null:
 *  `parseClauseSpec` refuses such a spec, so only code can hand one over. */
const nulled = (field: object, key: string) => {
    const spec = parsedSpecWith([{ name: "v", required: true, ...field }]);
    (spec.fields[0] as unknown as Record<string, unknown>)[key] = null;
    return spec;
};

describe("validateContent", () => {
    it("accepts a valid object with all required fields", () => {
        const spec = parsedSpecWith([
            { name: "name", type: "string", required: true, minLength: 1 },
            { name: "age", type: "integer", required: true, min: 0 },
        ]);
        expect(validateContent({ name: "Ada", age: 30 }, spec).ok).toBe(true);
    });

    it("permits optional fields to be missing", () => {
        const spec = parsedSpecWith([
            { name: "x", type: "string", required: true },
            { name: "y", type: "boolean", required: false },
        ]);
        expect(validateContent({ x: "ok" }, spec).ok).toBe(true);
    });

    it("validates bytes32-hex format", () => {
        const spec = parsedSpecWith([
            { name: "h", type: "string", required: true, format: "bytes32-hex" },
        ]);
        const valid = "0x" + "ab".repeat(32);
        expect(validateContent({ h: valid }, spec).ok).toBe(true);
    });

    it("validates address-hex format", () => {
        const spec = parsedSpecWith([
            { name: "a", type: "string", required: true, format: "address-hex" },
        ]);
        expect(validateContent({ a: "0x" + "0".repeat(40) }, spec).ok).toBe(true);
        expect(validateContent({ a: "0x" + "0".repeat(39) }, spec).ok).toBe(false);
    });

    it("an unknown (permissionlessly-declared) format validates as a plain string — the open format axis", () => {
        const spec = parsedSpecWith([
            { name: "loc", type: "string", required: true, format: "s2-cell-token" },
        ]);
        expect(validateContent({ loc: "89c25a31" }, spec).ok).toBe(true);
        // Non-strings still fail on TYPE, not format.
        expect(validateContent({ loc: 42 }, spec).ok).toBe(false);
    });

    it("validates bigint as decimal string", () => {
        const spec = parsedSpecWith([
            { name: "amount", type: "bigint", required: true, min: "0", max: "1000000000000000000000" },
        ]);
        expect(validateContent({ amount: "500000000000000000000" }, spec).ok).toBe(true);
        expect(validateContent({ amount: "-1" }, spec).ok).toBe(false);
        expect(validateContent({ amount: "9999999999999999999999" }, spec).ok).toBe(false);
    });

    it("keeps bigint content inside the uint256 word, unsigned", () => {
        const spec = parsedSpecWith([{ name: "v", type: "bigint", required: true, min: "-100" }]);
        const max = ((1n << 256n) - 1n).toString();
        expect(validateContent({ v: "0" }, spec).ok).toBe(true);
        expect(validateContent({ v: max }, spec).ok).toBe(true);
        expect(validateContent({ v: (1n << 256n).toString() }, spec).ok).toBe(false);
        expect(validateContent({ v: "-100" }, spec).ok).toBe(false);
        expect(validateContent({ v: "-0" }, spec).ok).toBe(false);
    });

    it("keeps integer content inside the safe range", () => {
        const spec = parsedSpecWith([{ name: "n", type: "integer", required: true }]);
        expect(validateContent({ n: Number.MAX_SAFE_INTEGER }, spec).ok).toBe(true);
        expect(validateContent({ n: -Number.MAX_SAFE_INTEGER }, spec).ok).toBe(true);
        expect(validateContent({ n: Number.MAX_SAFE_INTEGER + 1 }, spec).ok).toBe(false);
        expect(validateContent({ n: 1e21 }, spec).ok).toBe(false);
    });

    it("refuses an enum's sentinel as a value, alone and as an item of an array", () => {
        const spec = parsedSpecWith([
            { name: "court", type: "enum", required: true, values: ["none", "a"], sentinel: "none" },
            { name: "courts", type: "array", required: false, items: { type: "enum", values: ["none", "a"], sentinel: "none" } },
        ]);
        expect(validateContent({ court: "a", courts: ["a"] }, spec).ok).toBe(true);
        const refused = validateContent({ court: "none", courts: ["a", "none"] }, spec);
        expect(!refused.ok && refused.errors.map((e) => `${e.path} ${e.message}`)).toEqual([
            '$.court value "none" is the enum\'s sentinel, which is never a valid input',
            '$.courts[1] value "none" is the enum\'s sentinel, which is never a valid input',
        ]);
    });

    it("validates enum values", () => {
        const spec = parsedSpecWith([
            { name: "color", type: "enum", required: true, values: ["red", "green", "blue"] },
        ]);
        expect(validateContent({ color: "red" }, spec).ok).toBe(true);
        expect(validateContent({ color: "yellow" }, spec).ok).toBe(false);
    });

    it("validates array items recursively", () => {
        const spec = parsedSpecWith([
            {
                name: "tags", type: "array", required: true,
                items: { type: "string", name: "*", required: true, minLength: 1 },
                minItems: 1, maxItems: 5,
            },
        ]);
        expect(validateContent({ tags: ["a", "b"] }, spec).ok).toBe(true);
        expect(validateContent({ tags: [] }, spec).ok).toBe(false);
        expect(validateContent({ tags: ["a", "b", "c", "d", "e", "f"] }, spec).ok).toBe(false);
        expect(validateContent({ tags: ["a", ""] }, spec).ok).toBe(false);
    });

    it("enforces every pattern, a quantified group holding a quantifier included", () => {
        const plain = parsedSpecWith([{ name: "s", type: "string", required: true, pattern: "^a+$" }]);
        expect(validateContent({ s: "aaa" }, plain).ok).toBe(true);
        expect(validateContent({ s: "aab" }, plain).ok).toBe(false);

        const nested = parsedSpecWith([{ name: "s", type: "string", required: true, pattern: "(a+)+$" }]);
        expect(validateContent({ s: "aaaa" }, nested).ok).toBe(true);
        expect(validateContent({ s: "a".repeat(40) + "!" }, nested).ok).toBe(false);
        expect(validateContent({ s: "b" }, nested).ok).toBe(false);
    });

    it("validates nested objects", () => {
        const spec = parsedSpecWith([
            {
                name: "loc", type: "object", required: true,
                fields: [
                    { name: "lat", type: "integer", required: true, min: -90, max: 90 },
                    { name: "lon", type: "integer", required: true, min: -180, max: 180 },
                ],
            },
        ]);
        expect(validateContent({ loc: { lat: 40, lon: -74 } }, spec).ok).toBe(true);
        expect(validateContent({ loc: { lat: 91, lon: 0 } }, spec).ok).toBe(false);
    });

    it("rejects missing required fields", () => {
        const spec = parsedSpecWith([
            { name: "x", type: "string", required: true },
        ]);
        const result = validateContent({}, spec);
        expect(result.ok).toBe(false);
        expect(narrow(result, "ok", false).errors[0].path).toBe("$.x");
    });

    it("rejects unknown fields not declared in clause", () => {
        const spec = parsedSpecWith([
            { name: "x", type: "string", required: true },
        ]);
        const result = validateContent({ x: "ok", extra: "nope" }, spec);
        expect(result.ok).toBe(false);
        expect(narrow(result, "ok", false).errors.some(e => e.message.includes("unknown field"))).toBe(true);
    });

    it("uses stage override when provided", () => {
        const spec = parsedSpecWith(
            [{ name: "x", type: "string", required: true }],
            { 1: [{ name: "x", type: "string", required: true }, { name: "y", type: "boolean", required: true }] },
        );
        expect(validateContent({ x: "ok" }, spec).ok).toBe(true);
        expect(validateContent({ x: "ok" }, spec, { stage: 1 }).ok).toBe(false);
        expect(validateContent({ x: "ok", y: true }, spec, { stage: 1 }).ok).toBe(true);
    });

    it("falls back to default fields when stage has no override", () => {
        const spec = parsedSpecWith(
            [{ name: "x", type: "string", required: true }],
            { 1: [{ name: "x", type: "string", required: true }, { name: "y", type: "boolean", required: true }] },
        );
        expect(validateContent({ x: "ok" }, spec, { stage: 5 }).ok).toBe(true);
    });
});

describe("validateContent — the geohash grain cap, keyed on the spec's own attributes", () => {
    // A stranger's clause: no figaro id, other field names, the same
    // attributes. The rule reads `disposition` and the resolved format, never a
    // name, so the stranger's spec gets the rule the geolocation spec gets.
    const stranger = (disposition?: "public" | "private") => parsedSpecWith([
        {
            name: "grid", type: "string", required: true, maxLength: 40,
            ...(disposition !== undefined && { disposition }),
        },
        {
            name: "pickup", type: "string", required: true, maxLength: 40,
            ...(disposition !== undefined && { disposition }),
            formatFromField: "grid",
        },
        ...(disposition === "private" ? [BLINDING_FIELD] : []),
    ]);

    it("refuses a public geohash finer than six characters, and an absent disposition reads as public", () => {
        for (const spec of [stranger("public"), stranger()]) {
            const result = validateContent({ grid: "geohash", pickup: "dr5regw3p" }, spec);
            expect(result.ok).toBe(false);
            expect(narrow(result, "ok", false).errors.map((e) => e.path)).toEqual(["$.pickup"]);
            expect(validateContent({ grid: "geohash", pickup: "dr5reg" }, spec).ok).toBe(true);
        }
    });

    it("lets a private geohash keep twelve characters and refuses thirteen", () => {
        const spec = stranger("private");
        expect(validateContent({ grid: "geohash", pickup: "dr5regw3pzzz", blinding: BLINDING_VALUE }, spec).ok).toBe(true);
        expect(validateContent({ grid: "geohash", pickup: "dr5regw3pzzzz", blinding: BLINDING_VALUE }, spec).ok).toBe(false);
    });

    it("refuses a value within the cap that is no geohash, under a named format and a static one", () => {
        const fixed = parsedSpecWith([{ name: "loc", type: "string", required: true, format: "geohash" }]);
        const refused = (path: string) => [{ path, message: "not a geohash code, so its grain cannot be read" }];
        // `a`, upper case, a space and the empty string are outside the alphabet.
        for (const value of ["dr5a", "DR5REG", "US NY", ""]) {
            expect(narrow(validateContent({ grid: "geohash", pickup: value }, stranger()), "ok", false).errors).toEqual(refused("$.pickup"));
            expect(narrow(validateContent({ loc: value }, fixed), "ok", false).errors).toEqual(refused("$.loc"));
        }
    });

    it("bounds a standard it carries no grain knowledge of by maxLength only", () => {
        const spec = stranger("public");
        expect(validateContent({ grid: "maidenhead", pickup: "x".repeat(40) }, spec).ok).toBe(true);
        expect(validateContent({ grid: "maidenhead", pickup: "x".repeat(41) }, spec).ok).toBe(false);
    });

    it("resolves the format from the sibling's default when the sibling is absent", () => {
        const spec = parsedSpecWith([
            { name: "grid", type: "string", required: false, default: "geohash" },
            { name: "pickup", type: "string", required: true, formatFromField: "grid" },
        ]);
        expect(validateContent({ pickup: "dr5regw3p" }, spec).ok).toBe(false);
        expect(validateContent({ pickup: "dr5reg" }, spec).ok).toBe(true);
    });

    it("caps a field whose static format is geohash: a public one takes six characters and refuses seven", () => {
        // The cap reads the resolved format, static or named by a sibling;
        // `maxLength` stays the structural ceiling.
        for (const disposition of ["public", undefined] as const) {
            const spec = parsedSpecWith([{
                name: "loc", type: "string", required: true, format: "geohash", maxLength: 12,
                ...(disposition !== undefined && { disposition }),
            }]);
            expect(validateContent({ loc: "dr5reg" }, spec).ok).toBe(true);
            const result = validateContent({ loc: "dr5regw" }, spec);
            expect(result.ok).toBe(false);
            expect(narrow(result, "ok", false).errors.map((e) => e.path)).toEqual(["$.loc"]);
        }
    });

    it("lets a private field whose static format is geohash keep twelve characters and refuses thirteen", () => {
        const spec = parsedSpecWith([
            { name: "loc", type: "string", required: true, format: "geohash", disposition: "private" },
            BLINDING_FIELD,
        ]);
        expect(validateContent({ loc: "dr5regw3pzzz", blinding: BLINDING_VALUE }, spec).ok).toBe(true);
        expect(validateContent({ loc: "dr5regw3pzzzz", blinding: BLINDING_VALUE }, spec).ok).toBe(false);
    });

    it("caps each item of an array whose item spec is a static geohash, by the array field's disposition", () => {
        const arrayOf = (disposition?: "public" | "private") => parsedSpecWith([{
            name: "stops", type: "array", required: true,
            ...(disposition !== undefined && { disposition }),
            items: { name: "*", type: "string", required: true, format: "geohash" },
        }, ...(disposition === "private" ? [BLINDING_FIELD] : [])]);
        for (const spec of [arrayOf("public"), arrayOf()]) {
            expect(validateContent({ stops: ["dr5reg", "u4pruy"] }, spec).ok).toBe(true);
            const result = validateContent({ stops: ["dr5reg", "u4pruyd"] }, spec);
            expect(result.ok).toBe(false);
            expect(narrow(result, "ok", false).errors.map((e) => e.path)).toEqual(["$.stops[1]"]);
        }
        const fine = arrayOf("private");
        expect(validateContent({ stops: ["dr5regw3pzzz"], blinding: BLINDING_VALUE }, fine).ok).toBe(true);
        expect(validateContent({ stops: ["dr5regw3pzzzz"], blinding: BLINDING_VALUE }, fine).ok).toBe(false);
    });
});

// A strict JSON reader in another language (Rust's serde_json, for one)
// refuses a lone UTF-16 surrogate; JSON.parse keeps one. The SDK refuses it,
// so a party never signs content such a reader cannot read.
describe("validateContent — a lone UTF-16 surrogate", () => {
    const spec = parsedSpecWith([{ name: "s", type: "string", required: true }]);

    it("refuses a string holding a lone surrogate, high or low, as JSON.parse reads it", () => {
        for (const text of ['{"s":"\\ud800"}', '{"s":"a\\udfffb"}', '{"s":"\\udc00\\ud800"}', '{"s":"\\ud83d"}']) {
            const result = validateContent(JSON.parse(text), spec);
            expect(result.ok, text).toBe(false);
            const { errors } = narrow(result, "ok", false);
            expect(errors.map((e) => e.path)).toEqual(["$.s"]);
            expect(errors[0].message).toMatch(/^string /);
        }
    });

    it("accepts a surrogate pair", () => {
        expect(validateContent(JSON.parse('{"s":"\\ud83d\\ude9a"}'), spec).ok).toBe(true);
        expect(validateContent({ s: "🚚" }, spec).ok).toBe(true);
    });
});

describe("validateContent — a value of another type, by the refusal's own words", () => {
    const messages = (r: ReturnType<typeof validateContent>) => (r.ok ? [] : r.errors.map((e) => `${e.path} ${e.message}`));
    const one = (field: object) => parsedSpecWith([{ name: "v", required: true, ...field }]);
    const list = (items: object) => parsedSpecWith([{ name: "v", type: "array", required: true, items }]);

    it("names the type it got for an integer, a bigint, an enum and a boolean", () => {
        expect(messages(validateContent({ v: "x" }, one({ type: "integer" })))).toEqual(["$.v expected integer, got string"]);
        expect(messages(validateContent({ v: 1.5 }, one({ type: "integer" })))).toEqual(["$.v expected integer, got number"]);
        expect(messages(validateContent({ v: 5 }, one({ type: "bigint" })))).toEqual(["$.v expected bigint as decimal string, got number"]);
        expect(messages(validateContent({ v: 5 }, one({ type: "enum", values: ["a", "5"] })))).toEqual(["$.v expected enum string, got number"]);
        expect(messages(validateContent({ v: 5n }, one({ type: "boolean" })))).toEqual(["$.v expected boolean, got bigint"]);
    });

    it("refuses a list item that is undefined, which no JSON text holds, once and by its type", () => {
        const content = { v: [undefined] };
        expect(messages(validateContent(content, list({ type: "string" })))).toEqual(["$.v[0] expected string, got undefined"]);
        expect(messages(validateContent(content, list({ type: "string", format: "geohash" })))).toEqual(["$.v[0] expected string, got undefined"]);
        expect(messages(validateContent(content, list({ type: "bigint" })))).toEqual(["$.v[0] expected bigint as decimal string, got undefined"]);
        expect(messages(validateContent(content, list({ type: "enum", values: ["a"] })))).toEqual(["$.v[0] expected enum string, got undefined"]);
    });

    it("admits a content whose pattern work is exactly the bound, and refuses the next value", () => {
        // `a{64}` has an expanded size of 128; a value of 1,024 characters costs 2^17, and 128 of them 2^24.
        const spec = list({ type: "string", pattern: "a{64}" });
        const value = "a".repeat(1024);
        expect(validateContent({ v: Array.from({ length: 128 }, () => value) }, spec).ok).toBe(true);
        expect(messages(validateContent({ v: Array.from({ length: 129 }, () => value) }, spec))).toEqual(["$ content too long for its patterns"]);
    });

    it("admits a content whose pattern work is the bound to the unit, and refuses one unit more", () => {
        // 127 values of 1,024 characters under `a{64}` (size 128) cost 127 * 2^17; a value of
        // 2^17 characters under `a` (size 1) costs 2^17 more, so the total is exactly 2^24.
        const spec = parsedSpecWith([
            { name: "v", type: "array", required: true, items: { type: "string", pattern: "a{64}" } },
            { name: "w", type: "string", required: true, pattern: "a" },
        ]);
        const v = Array.from({ length: 127 }, () => "a".repeat(1024));
        expect(validateContent({ v, w: "a".repeat(1 << 17) }, spec).ok).toBe(true);
        expect(messages(validateContent({ v, w: "a".repeat((1 << 17) + 1) }, spec))).toEqual(["$ content too long for its patterns"]);
    });

    it("refuses a null value of a field, optional or required: null is no absence", () => {
        // A JSON text holds null, so a content parsed from one can carry it.
        expect(messages(validateContent({ v: null }, parsedSpecWith([{ name: "v", type: "string", required: false }])))).toEqual(["$.v expected string, got object"]);
        expect(messages(validateContent({ v: null }, parsedSpecWith([{ name: "v", type: "integer", required: true }])))).toEqual(["$.v expected integer, got object"]);
    });

    it("reads a null bound of a spec built in code as zero, never as no bound", () => {
        // `parseClauseSpec` refuses a null bound; a spec built in code can carry one.
        expect(validateContent({ v: "a" }, nulled({ type: "string" }, "maxLength")).ok).toBe(false);
        expect(validateContent({ v: 1 }, nulled({ type: "integer" }, "max")).ok).toBe(false);
        expect(validateContent({ v: -1 }, nulled({ type: "integer" }, "min")).ok).toBe(false);
        expect(validateContent({ v: [1] }, nulled({ type: "array", items: { type: "integer" } }, "maxItems")).ok).toBe(false);
    });

    it("reads a list item's grain from its own format when the field it names carries no value", () => {
        const spec = parsedSpecWith([
            { name: "std", type: "string", required: false },
            { name: "v", type: "array", required: true, items: { type: "string", formatFromField: "std", format: "geohash" } },
        ]);
        expect(validateContent({ v: ["9q8yy"] }, spec).ok).toBe(true);
        expect(messages(validateContent({ v: ["9q8yyk8ytpxr"] }, spec)).join()).toContain("a public geohash carries at most");
    });

    it("words the refusal of a code finer than its cap by its own standard", () => {
        const spec = one({ type: "string", format: "h3" });
        expect(validateContent({ v: "8828308281fffff" }, spec).ok).toBe(true);
        expect(messages(validateContent({ v: "8928308280fffff" }, spec)))
            .toEqual(["$.v a public h3 code carries at most resolution 8; this one carries 9"]);
    });
});

describe("validateContent — a spec built without the parser, with null where a rule stands", () => {
    // `parseClauseSpec` refuses a null bound, pattern or limit; a caller that hands
    // `validateContent` a spec read from JSON without it can carry one. Such a rule
    // refuses the value, or the call throws: it never lets the value pass unchecked.
    const passes = (content: unknown, spec: ReturnType<typeof parsedSpecWith>) => {
        try {
            return validateContent(content, spec).ok;
        } catch {
            return false;
        }
    };

    it("refuses under a null maxLength, pattern, min, max or maxItems", () => {
        expect(passes({ v: "abc" }, nulled({ type: "string" }, "maxLength"))).toBe(false);
        expect(passes({ v: "abc" }, nulled({ type: "string" }, "pattern"))).toBe(false);
        expect(passes({ v: -1 }, nulled({ type: "integer" }, "min"))).toBe(false);
        expect(passes({ v: 1 }, nulled({ type: "integer" }, "max"))).toBe(false);
        expect(passes({ v: "1" }, nulled({ type: "bigint" }, "min"))).toBe(false);
        expect(passes({ v: "1" }, nulled({ type: "bigint" }, "max"))).toBe(false);
        expect(passes({ v: ["a"] }, nulled({ type: "array", items: { type: "string" } }, "maxItems"))).toBe(false);
    });

    it("passes the same values when the rule is absent", () => {
        expect(passes({ v: "abc" }, parsedSpecWith([{ name: "v", required: true, type: "string" }]))).toBe(true);
        expect(passes({ v: -1 }, parsedSpecWith([{ name: "v", required: true, type: "integer" }]))).toBe(true);
        expect(passes({ v: "1" }, parsedSpecWith([{ name: "v", required: true, type: "bigint" }]))).toBe(true);
        expect(passes({ v: ["a"] }, parsedSpecWith([{ name: "v", required: true, type: "array", items: { type: "string" } }]))).toBe(true);
    });
});

describe("validateSignedContent — the empty anchor", () => {
    const anchored = { ...parsedSpecWith([{ name: "v", type: "boolean", required: false }]), emptyAnchor: true as const };

    it("is the empty object and nothing else, whatever the type of the other value", () => {
        expect(validateSignedContent({}, anchored).ok).toBe(true);
        for (const content of [5, 0, true, 5n, "", "x", undefined, null, [], () => undefined, { v: true }]) {
            expect(validateSignedContent(content, anchored).ok).toBe(false);
        }
    });
});
