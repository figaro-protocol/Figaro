import { describe, expect, it } from "vitest";
import { decodeAbiParameters, encodeAbiParameters } from "viem";
import { decodeContentFromSpec, encodeContentFromSpec } from "../../src/clauses/encode.js";
import { parseClauseSpec } from "../../src/clauses/spec.js";
import { validateContent } from "../../src/clauses/validate.js";

// The encoder is clause-agnostic; these specs are synthetic. Stage selection
// must mirror validateContent's: a declared `stages[N]` override drives the
// encoding, an undeclared stage falls back to the default fields.
function specOf(fields: object[], stages?: Record<number, object[]>) {
    const result = parseClauseSpec({
        clauseId: "t", version: 1, title: "T", description: "D",
        fields,
        ...(stages !== undefined && { stages }),
    });
    if (!result.ok) throw new Error("test setup: spec failed to parse: " + JSON.stringify(result.errors));
    return result.spec;
}

describe("encodeContentFromSpec — stage selection", () => {
    const spec = specOf(
        [{ name: "x", type: "string", required: true }],
        { 1: [
            { name: "grams", type: "integer", required: true, min: 0 },
            { name: "evidenceUri", type: "string", required: false },
        ] },
    );

    it("encodes against the declared stage override", () => {
        const bytes = encodeContentFromSpec(spec, { grams: 1200 }, { stage: 1 });
        const [grams, evidenceUri] = decodeAbiParameters(
            [{ type: "uint256" }, { type: "string" }],
            bytes,
        );
        expect(grams).toBe(1200n);
        expect(evidenceUri).toBe(""); // absent optional → ABI zero-value
    });

    it("falls back to default fields when the stage has no override", () => {
        const bytes = encodeContentFromSpec(spec, { x: "ok" }, { stage: 5 });
        const [x] = decodeAbiParameters([{ type: "string" }], bytes);
        expect(x).toBe("ok");
    });

    it("encodes default fields when no stage is passed", () => {
        const bytes = encodeContentFromSpec(spec, { x: "ok" });
        const [x] = decodeAbiParameters([{ type: "string" }], bytes);
        expect(x).toBe("ok");
    });

    it("throws on a required stage field absent from content", () => {
        expect(() => encodeContentFromSpec(spec, {}, { stage: 1 }))
            .toThrow(/grams: required field is absent/);
    });

    it("decodeContentFromSpec round-trips encoded stage content", () => {
        const bytes = encodeContentFromSpec(
            spec,
            { grams: 1200, evidenceUri: "ipfs://bafy" },
            { stage: 1 },
        );
        expect(decodeContentFromSpec(spec, bytes, { stage: 1 }))
            .toEqual({ grams: 1200, evidenceUri: "ipfs://bafy" });
        // Default-field content round-trips without a stage.
        const defaultBytes = encodeContentFromSpec(spec, { x: "ok" });
        expect(decodeContentFromSpec(spec, defaultBytes)).toEqual({ x: "ok" });
    });

    it("decodeContentFromSpec returns a field named __proto__, constructor or toString as an own property", () => {
        const names = ["__proto__", "constructor", "toString"];
        const spec = specOf([
            ...names.map((name) => ({ name, type: "string", required: true })),
            { name: "o", type: "object", required: true, fields: names.map((name) => ({ name, type: "integer", required: true })) },
        ]);
        // JSON.parse makes each name an own property, as content read off the wire is.
        const content = JSON.parse('{"__proto__":"p","constructor":"c","toString":"t","o":{"__proto__":1,"constructor":2,"toString":3}}');
        const decoded = decodeContentFromSpec(spec, encodeContentFromSpec(spec, content));
        const nested = decoded.o as Record<string, unknown>;
        for (const [at, expected] of [[decoded, ["p", "c", "t"]], [nested, [1, 2, 3]]] as const) {
            expect(Object.keys(at)).toEqual(expect.arrayContaining(names));
            names.forEach((name, i) => {
                expect(Object.prototype.hasOwnProperty.call(at, name), name).toBe(true);
                expect(Object.getOwnPropertyDescriptor(at, name)?.value, name).toBe(expected[i]);
            });
            expect(Object.getPrototypeOf(at)).toBe(Object.prototype);
        }
        expect(JSON.stringify(decoded)).toBe(JSON.stringify(content));
    });

    it("integers are SIGNED — a negative witness value round-trips (int256, not uint256)", () => {
        const cold = specOf([], { 1: [
            { name: "observedMinC", type: "integer", required: true, min: -273, max: 100 },
            { name: "observedMaxC", type: "integer", required: true, min: -273, max: 100 },
        ] });
        const record = { observedMinC: -24, observedMaxC: -19 };
        const bytes = encodeContentFromSpec(cold, record, { stage: 1 });
        expect(decodeContentFromSpec(cold, bytes, { stage: 1 })).toEqual(record);
    });

    it("decodeContentFromSpec maps enum ordinals and nested shapes back to JSON", () => {
        const rich = specOf([
            { name: "band", type: "enum", required: true, values: ["zone-wifi", "nearby-ble"] },
            { name: "docs", type: "array", required: false, items: {
                type: "object", fields: [
                    { name: "title", type: "string", required: true },
                    { name: "pinned", type: "boolean", required: true },
                ],
            } },
        ]);
        const content = { band: "nearby-ble", docs: [{ title: "record", pinned: true }] };
        const bytes = encodeContentFromSpec(rich, content);
        expect(decodeContentFromSpec(rich, bytes)).toEqual(content);
    });

    it("agrees with validateContent on the same stage selection", () => {
        // Content valid at stage 1 but not at the default fields — both
        // layers must pick the same field set for the same stage input.
        const content = { grams: 42 };
        expect(validateContent(content, spec, { stage: 1 }).ok).toBe(true);
        expect(validateContent(content, spec).ok).toBe(false);
        expect(() => encodeContentFromSpec(spec, content, { stage: 1 })).not.toThrow();
        expect(() => encodeContentFromSpec(spec, content)).toThrow();
    });
});

describe("encodeContentFromSpec and decodeContentFromSpec — the edges of each check", () => {
    const word = (n: bigint) => encodeAbiParameters([{ type: "int256" }], [n]);

    it("an absent optional field of each type encodes as that type's zero value", () => {
        const spec = specOf([
            { name: "flag", type: "boolean", required: false },
            { name: "count", type: "integer", required: false },
            { name: "amount", type: "bigint", required: false },
            { name: "kind", type: "enum", required: false, values: ["a", "b"] },
            { name: "hash", type: "string", required: false, format: "bytes32-hex" },
            { name: "wallet", type: "string", required: false, format: "address-hex" },
            { name: "blob", type: "string", required: false, format: "bytes-hex" },
            { name: "note", type: "string", required: false },
            { name: "list", type: "array", required: false, items: { name: "item", type: "integer", required: true } },
            { name: "pair", type: "object", required: false, fields: [
                { name: "wallet", type: "string", required: true, format: "address-hex" },
                { name: "note", type: "string", required: true },
            ] },
        ]);
        const zero = encodeAbiParameters(
            [
                { type: "bool" }, { type: "int256" }, { type: "uint256" }, { type: "uint8" },
                { type: "bytes32" }, { type: "address" }, { type: "bytes" }, { type: "string" },
                { type: "int256[]" },
                { type: "tuple", components: [{ type: "address" }, { type: "string" }] },
            ],
            [false, 0n, 0n, 0, `0x${"0".repeat(64)}`, `0x${"0".repeat(40)}`, "0x", "", [], [`0x${"0".repeat(40)}`, ""]] as never,
        );
        expect(encodeContentFromSpec(spec, {})).toBe(zero);
        expect(decodeContentFromSpec(spec, zero)).toEqual({
            flag: false, count: 0, amount: "0", kind: "a",
            hash: `0x${"0".repeat(64)}`, wallet: `0x${"0".repeat(40)}`, blob: "0x", note: "",
            list: [], pair: { wallet: `0x${"0".repeat(40)}`, note: "" },
        });
    });

    it("a boolean is an ABI bool: true and false encode as one and zero, and no other word decodes", () => {
        const spec = specOf([{ name: "flag", type: "boolean", required: true }]);
        expect(encodeContentFromSpec(spec, { flag: true })).toBe(word(1n));
        expect(encodeContentFromSpec(spec, { flag: false })).toBe(word(0n));
        expect(() => decodeContentFromSpec(spec, word(2n))).toThrow();
    });

    it("a required field given as null is absent", () => {
        const spec = specOf([{ name: "flag", type: "boolean", required: true }]);
        expect(() => encodeContentFromSpec(spec, { flag: null })).toThrow("field flag: required field is absent");
        expect(() => encodeContentFromSpec(spec, {})).toThrow("field flag: required field is absent");
    });

    it("an enum value the spec does not declare is refused by name", () => {
        const spec = specOf([{ name: "kind", type: "enum", required: true, values: ["a", "b"] }]);
        expect(() => encodeContentFromSpec(spec, { kind: "c" })).toThrow('field kind: "c" is not a declared enum value');
    });

    it("an enum's empty string decodes as the empty string, and an ordinal past the values as the ordinal", () => {
        const spec = specOf([{ name: "kind", type: "enum", required: true, values: ["", "b"] }]);
        expect(decodeContentFromSpec(spec, word(0n))).toEqual({ kind: "" });
        expect(decodeContentFromSpec(spec, word(1n))).toEqual({ kind: "b" });
        expect(decodeContentFromSpec(spec, word(7n))).toEqual({ kind: 7 });
    });

    it("an integer decodes as a number up to each safe bound, and as a bigint one past it", () => {
        const spec = specOf([{ name: "count", type: "integer", required: true }]);
        const max = BigInt(Number.MAX_SAFE_INTEGER);
        const min = BigInt(Number.MIN_SAFE_INTEGER);
        expect(decodeContentFromSpec(spec, word(max))).toEqual({ count: Number.MAX_SAFE_INTEGER });
        expect(decodeContentFromSpec(spec, word(min))).toEqual({ count: Number.MIN_SAFE_INTEGER });
        expect(decodeContentFromSpec(spec, word(max + 1n))).toEqual({ count: max + 1n });
        expect(decodeContentFromSpec(spec, word(min - 1n))).toEqual({ count: min - 1n });
    });

    it("a decoded field is writable and configurable, at the top and inside an object", () => {
        const spec = specOf([
            { name: "count", type: "integer", required: true },
            { name: "pair", type: "object", required: true, fields: [{ name: "note", type: "string", required: true }] },
        ]);
        const decoded = decodeContentFromSpec(spec, encodeContentFromSpec(spec, { count: 1, pair: { note: "n" } }));
        const own = { enumerable: true, writable: true, configurable: true };
        expect(Object.getOwnPropertyDescriptor(decoded, "count")).toEqual({ value: 1, ...own });
        expect(Object.getOwnPropertyDescriptor(decoded.pair, "note")).toEqual({ value: "n", ...own });
    });
});
