/**
 * The signer's request parser, `parseRequest` of `src/signer/wire.ts`: the
 * one reader of every line a client sends the process that holds the key.
 */
import { describe, expect, it } from "vitest";
import { parseRequest, wireStringify } from "../src/signer/wire.js";

const line = (value: unknown): string => JSON.stringify(value);

describe("signer wire — a request line", () => {
    it("parses each of the four operations, with and without params", () => {
        for (const op of ["health", "signTypedData", "signTransaction", "signMessage"]) {
            expect(parseRequest(line({ id: 7, op }))).toStrictEqual({ id: 7, op, params: undefined });
            expect(parseRequest(line({ id: 0, op, params: { a: "1" } }))).toStrictEqual({ id: 0, op, params: { a: "1" } });
        }
    });

    it("keeps a request whose own keys are named like an object's conversions", () => {
        const odd = { valueOf: 1, toString: 1 };
        expect(parseRequest(line({ id: 1, op: "health", ...odd }))).toStrictEqual({ id: 1, op: "health", params: undefined });
        expect(parseRequest(line({ id: 1, op: "health", params: odd }))).toStrictEqual({ id: 1, op: "health", params: odd });
    });

    it("returns null, and never throws, for a line that is no JSON object", () => {
        for (const text of ["{", "", "null", "5", '"health"', "true", "[]", '[{"id":1,"op":"health"}]']) {
            expect(parseRequest(text)).toBeNull();
        }
    });

    it("returns null for an id that is no integer", () => {
        for (const id of ["1", 1.5, null, true, undefined]) {
            expect(parseRequest(line({ id, op: "health" }))).toBeNull();
        }
    });

    it("returns null for an operation outside the four, wherever it sorts", () => {
        for (const op of ["aaa", "sign", "zzz", "", 5, null, undefined]) {
            expect(parseRequest(line({ id: 1, op }))).toBeNull();
        }
    });

    it("returns null for params that are no object", () => {
        for (const params of ["x", 5, true, null, [], [{ a: 1 }]]) {
            expect(parseRequest(line({ id: 1, op: "signMessage", params }))).toBeNull();
        }
    });
});

describe("signer wire — serializing", () => {
    it("writes a bigint as its decimal string and leaves every other value as JSON has it", () => {
        expect(wireStringify({ a: 10n ** 30n, b: 1, c: "x", d: true, e: null, f: [2n] })).toBe(
            '{"a":"1000000000000000000000000000000","b":1,"c":"x","d":true,"e":null,"f":["2"]}',
        );
    });
});
