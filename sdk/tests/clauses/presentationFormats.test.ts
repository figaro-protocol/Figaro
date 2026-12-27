// The two value formats of a credential presentation: the reference parsers
// (`parsePresentationRequest`, `parsePresentation`) and the published schemas
// (`presentation-request.schema.json`, `presentation.schema.json`) agree on
// every value of the corpus below, an encoded value round-trips, and a
// malformed value is refused with the path of what breaks.
import { describe, expect, it } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
    encodePresentation,
    encodePresentationRequest,
    parsePresentation,
    parsePresentationRequest,
    type PresentationRequestV1,
    type PresentationV1,
} from "../../src/clauses/index.js";
import requestSchema from "../../src/clauses/presentation-request.schema.json" with { type: "json" };
import presentationSchema from "../../src/clauses/presentation.schema.json" with { type: "json" };
import { canonicalize } from "../../src/agreement.js";
import { narrow } from "../../../test/fixtures/narrow.js";

const ajv = new Ajv2020({ allErrors: true, strict: false });
const requestBySchema = ajv.compile(requestSchema);
const presentationBySchema = ajv.compile(presentationSchema);

const REQUEST: PresentationRequestV1 = {
    holder: "seller",
    standard: "example-standard-v1",
    query: { claims: [{ path: ["license", "class"], values: ["C"] }] },
    issuers: ["https://issuer.example"],
    maxStatusAge: 86_400,
};
const PRESENTATION: PresentationV1 = {
    standard: "example-standard-v1",
    presentation: "eyJhbGciOiJFUzI1NiJ9.e30.c2ln~",
    issuerMaterial: { keys: [{ kty: "EC", crv: "P-256", x: "AA", y: "AA" }] },
};

describe("presentation-request-v1", () => {
    it("an encoded request parses back to the same request, and its text is the canonical JSON", () => {
        const text = encodePresentationRequest(REQUEST);
        expect(text).toBe(canonicalize(REQUEST));
        const parsed = parsePresentationRequest(text);
        expect(parsed).toEqual({ ok: true, value: REQUEST });
        expect(requestBySchema(JSON.parse(text)), JSON.stringify(requestBySchema.errors)).toBe(true);
    });

    const malformed: ReadonlyArray<readonly [string, unknown, string]> = [
        ["a holder that is no party of an order", { ...REQUEST, holder: "issuer" }, "$.holder"],
        ["an empty standard", { ...REQUEST, standard: "" }, "$.standard"],
        ["a null query", { ...REQUEST, query: null }, "$.query"],
        ["no issuers list", { holder: "buyer", standard: "s", query: {} }, "$.issuers"],
        ["an empty issuer", { ...REQUEST, issuers: [""] }, "$.issuers[0]"],
        ["a circuit key that is not 32 bytes", { ...REQUEST, circuitKey: "0x1234" }, "$.circuitKey"],
        ["a negative status age", { ...REQUEST, maxStatusAge: -1 }, "$.maxStatusAge"],
        ["a key the format does not declare", { ...REQUEST, nonce: "1" }, "$.nonce"],
    ];
    it.each(malformed)("refuses %s, in the parser with its path and in the schema", (_name, value, path) => {
        const parsed = narrow(parsePresentationRequest(canonicalize(value)), "ok", false);
        expect(parsed.errors.map((e) => e.path)).toContain(path);
        expect(requestBySchema(value)).toBe(false);
        expect(() => encodePresentationRequest(value as PresentationRequestV1)).toThrow(path);
    });

    it("refuses a value that is not a string, not JSON, not an object, or not in canonical form, at $", () => {
        for (const text of [42, "{not json", "[]", JSON.stringify(REQUEST, null, 2)]) {
            const parsed = narrow(parsePresentationRequest(text), "ok", false);
            expect(parsed.errors[0]!.path).toBe("$");
        }
    });

    it("refuses a value that carries a prototype key, which a reader strips, so the text is no longer canonical", () => {
        const text = `{"__proto__":{"x":1},${canonicalize(REQUEST).slice(1)}`;
        expect(parsePresentationRequest(text).ok).toBe(false);
    });
});

describe("presentation-v1", () => {
    it("an encoded presentation parses back to the same presentation, and the schema accepts it", () => {
        const text = encodePresentation(PRESENTATION);
        expect(parsePresentation(text)).toEqual({ ok: true, value: PRESENTATION });
        expect(presentationBySchema(JSON.parse(text)), JSON.stringify(presentationBySchema.errors)).toBe(true);
    });

    const malformed: ReadonlyArray<readonly [string, unknown, string]> = [
        ["no standard", { presentation: "x" }, "$.standard"],
        ["no presentation", { standard: "s" }, "$.presentation"],
        ["a null presentation", { standard: "s", presentation: null }, "$.presentation"],
        ["a key the format does not declare", { ...PRESENTATION, challenge: "0x00" }, "$.challenge"],
    ];
    it.each(malformed)("refuses %s, in the parser with its path and in the schema", (_name, value, path) => {
        const parsed = narrow(parsePresentation(canonicalize(value)), "ok", false);
        expect(parsed.errors.map((e) => e.path)).toContain(path);
        expect(presentationBySchema(value)).toBe(false);
        expect(() => encodePresentation(value as PresentationV1)).toThrow();
    });
});

describe("the two presentation formats — the edges of each check", () => {
    const at = (path: string, message: string) => ({ ok: false, errors: [{ path, message }] });
    const requestOf = (over: Record<string, unknown>) => parsePresentationRequest(canonicalize({ ...REQUEST, ...over }));

    it("a value that is no string is refused as no string, whatever its type", () => {
        for (const value of [42, undefined, null, true, {}, [], REQUEST]) {
            expect(parsePresentationRequest(value)).toEqual(at("$", "the value is a string holding canonical JSON"));
            expect(parsePresentation(value)).toEqual(at("$", "the value is a string holding canonical JSON"));
        }
    });

    it("a string that is not JSON gives that one error, and a string of JSON that is no object gives its own", () => {
        expect(parsePresentationRequest("{not json")).toEqual(at("$", "the value is not JSON"));
        for (const text of ["[]", "42", "null", '"text"']) {
            expect(parsePresentationRequest(text)).toEqual(at("$", "the value is a JSON object"));
        }
    });

    it("an object whose keys are not sorted is not canonical, wherever its text sorts beside the canonical one", () => {
        const canonical = canonicalize(REQUEST);
        const { holder, ...rest } = REQUEST;
        const holderLast = JSON.stringify({ ...rest, holder });
        expect(holderLast > canonical).toBe(true);
        const spaced = JSON.stringify(REQUEST, null, 1);
        expect(spaced < canonical).toBe(true);
        for (const text of [holderLast, spaced]) {
            expect(parsePresentationRequest(text)).toEqual(at("$", "the value is not in canonical form (sorted keys at every depth, no whitespace)"));
        }
    });

    it("the holder is the word seller or the word buyer, and no other value or none", () => {
        expect(requestOf({ holder: "buyer" }).ok).toBe(true);
        expect(requestOf({ holder: "seller" }).ok).toBe(true);
        for (const holder of ["aaa", "issuer", "zzz", 1, null]) {
            expect(requestOf({ holder })).toEqual(at("$.holder", 'holder is "seller" or "buyer"'));
        }
        const { holder: _holder, ...none } = REQUEST;
        expect(parsePresentationRequest(canonicalize(none))).toEqual(at("$.holder", 'holder is "seller" or "buyer"'));
    });

    it("a standard or an issuer that is a number is refused", () => {
        expect(requestOf({ standard: 5 })).toEqual(at("$.standard", "standard is a non-empty string"));
        expect(parsePresentation(canonicalize({ ...PRESENTATION, standard: 5 }))).toEqual(at("$.standard", "standard is a non-empty string"));
        expect(requestOf({ issuers: ["https://issuer.example", 5] })).toEqual(at("$.issuers[1]", "an issuer is a non-empty string"));
    });

    it("a circuit key is 32 bytes of lower-case hex: accepted so, refused in upper case or as null", () => {
        const key = `0x${"ab".repeat(32)}`;
        expect(requestOf({ circuitKey: key })).toEqual({ ok: true, value: { ...REQUEST, circuitKey: key } });
        for (const circuitKey of [`0x${"AB".repeat(32)}`, `0x${"aB".repeat(32)}`, null]) {
            expect(requestOf({ circuitKey })).toEqual(at("$.circuitKey", "circuitKey is 32 bytes of lower-case hex"));
        }
    });

    it("a status age of zero is accepted, and null, a fraction or a string is refused", () => {
        expect(requestOf({ maxStatusAge: 0 }).ok).toBe(true);
        for (const maxStatusAge of [null, 1.5, "60", true]) {
            expect(requestOf({ maxStatusAge })).toEqual(at("$.maxStatusAge", "maxStatusAge is a non-negative integer of seconds"));
        }
    });

    it("the encoders refuse a value that is no plain object, as no JSON object", () => {
        for (const value of [undefined, null, "text", [REQUEST]]) {
            expect(() => encodePresentationRequest(value as unknown as PresentationRequestV1)).toThrow(new Error("encodePresentationRequest: $: the value is a JSON object"));
            expect(() => encodePresentation(value as unknown as PresentationV1)).toThrow(new Error("encodePresentation: $: the value is a JSON object"));
        }
    });
});
