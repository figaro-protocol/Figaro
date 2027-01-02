/**
 * The SDK's shared predicates and readers, from the package entry: one home
 * for each shape check (`types.ts`) and the chunked log reader other surfaces
 * adopt in place of their own copies.
 */
import { describe, expect, it } from "vitest";
import * as sdk from "../src/index.js";
import { equalBytes, isBytesHex, isHexQuantity } from "../src/types.js";
import { b64UrlDecodeCanonical } from "../src/handoff/ecdh.js";
import { logClient } from "./coreLogs.js";

describe("the shape predicates (src/types.ts)", () => {
    it("isBytes32Hex and isAddressHex take exactly 32 and 20 bytes of hex, either case", () => {
        expect(sdk.isBytes32Hex(`0x${"aB".repeat(32)}`)).toBe(true);
        expect(sdk.isBytes32Hex(`0x${"ab".repeat(31)}`)).toBe(false);
        expect(sdk.isBytes32Hex(`0x${"ab".repeat(32)}0`)).toBe(false);
        expect(sdk.isBytes32Hex(`0x${"zz".repeat(32)}`)).toBe(false);
        expect(sdk.isBytes32Hex(32)).toBe(false);
        expect(sdk.isAddressHex(`0x${"Cd".repeat(20)}`)).toBe(true);
        expect(sdk.isAddressHex(`0x${"cd".repeat(21)}`)).toBe(false);
        expect(sdk.isAddressHex(`${"cd".repeat(20)}`)).toBe(false);
    });

    it("isBytesHex takes 0x and whole bytes of hex, possibly none, either case", () => {
        for (const ok of ["0x", "0x00", "0xaBcD", `0x${"ab".repeat(33)}`]) expect(isBytesHex(ok), ok).toBe(true);
        for (const no of ["", "ab", "0x0", "0xabc", "0xzz", "0Xab", "0xab "]) expect(isBytesHex(no), no).toBe(false);
    });

    it("isDecimalIntegerString takes the published format's decimal integer and nothing BigInt would coerce", () => {
        for (const ok of ["0", "-1", "123456789012345678901234567890", "007"]) expect(sdk.isDecimalIntegerString(ok), ok).toBe(true);
        for (const no of ["", "-", "+1", " 1", "1 ", "0x10", "1.0", "1e3", "١٢"]) expect(sdk.isDecimalIntegerString(no), no).toBe(false);
        expect(sdk.isDecimalIntegerString(12)).toBe(false);
    });

    it("isHexQuantity takes 0x and one hex digit or more, as JSON-RPC writes a quantity", () => {
        for (const ok of ["0x0", "0x1", "0xaa36a7", "0xAB"]) expect(isHexQuantity(ok), ok).toBe(true);
        for (const no of ["0x", "0X1", "1", "0xg", "0x1 ", 1, ["0x1"], undefined]) expect(isHexQuantity(no), String(no)).toBe(false);
    });

    it("each string predicate refuses a value that is no string, even one that prints as a match", () => {
        const printed: [(value: unknown) => boolean, string][] = [
            [sdk.isBytes32Hex, `0x${"ab".repeat(32)}`],
            [sdk.isAddressHex, `0x${"ab".repeat(20)}`],
            [isBytesHex, "0xab"],
            [isHexQuantity, "0x1"],
            [sdk.isDecimalIntegerString, "12"],
            [sdk.isDecimalAmountString, "12"],
        ];
        for (const [predicate, text] of printed) {
            expect(predicate(text), predicate.name).toBe(true);
            for (const value of [[text], { toString: () => text }, 12, Symbol("s"), undefined, null]) expect(predicate(value), predicate.name).toBe(false);
        }
    });

    it("hexEqual ignores case, and a missing value equals nothing, itself included", () => {
        const lower = `0x${"ab".repeat(20)}`;
        expect(sdk.hexEqual(lower, `0x${"AB".repeat(20)}`)).toBe(true);
        expect(sdk.hexEqual(lower, `0X${"aB".repeat(20)}`)).toBe(true);
        expect(sdk.hexEqual(lower, `0x${"ab".repeat(19)}ac`)).toBe(false);
        expect(sdk.hexEqual(lower, `${lower}00`)).toBe(false);
        for (const missing of [null, undefined]) {
            expect(sdk.hexEqual(missing, lower)).toBe(false);
            expect(sdk.hexEqual(lower, missing)).toBe(false);
            expect(sdk.hexEqual(missing, missing)).toBe(false);
        }
        expect(sdk.hexEqual(null, undefined)).toBe(false);
        // A value that is no text, reaching the function past its types, equals nothing either.
        expect(sdk.hexEqual(1 as unknown as string, 1 as unknown as string)).toBe(false);
        expect(sdk.hexEqual([lower] as unknown as string, lower)).toBe(false);
    });

    it("equalBytes takes the same bytes at the same length and nothing else", () => {
        expect(equalBytes(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 3))).toBe(true);
        expect(equalBytes(new Uint8Array(0), new Uint8Array(0))).toBe(true);
        expect(equalBytes(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 4))).toBe(false);
        expect(equalBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 2, 0))).toBe(false);
    });

    it("b64UrlDecodeCanonical decodes only the canonical unpadded form and names the rule another form breaks", () => {
        expect(b64UrlDecodeCanonical("AQID")).toEqual(Uint8Array.of(1, 2, 3));
        expect(b64UrlDecodeCanonical("AQI")).toEqual(Uint8Array.of(1, 2));
        expect(b64UrlDecodeCanonical("-_8")).toEqual(Uint8Array.of(0xfb, 0xff));
        for (const text of ["", "AQI=", "+/8", "AQ ID", "A", "AQIDA"]) expect(b64UrlDecodeCanonical(text), text).toBe("not base64url");
        // Stray bits in the last character: the same bytes as "AQI" and "AQ", so not the canonical text.
        for (const text of ["AQJ", "AR"]) expect(b64UrlDecodeCanonical(text), text).toBe("not canonical base64url");
    });

    it("bigintAsDecimal writes a bigint as its decimal string at any depth and leaves every other value", () => {
        expect(JSON.stringify({ a: 1n, b: [2n ** 64n, -3n], c: "4", d: 5, e: null }, sdk.bigintAsDecimal))
            .toBe('{"a":"1","b":["18446744073709551616","-3"],"c":"4","d":5,"e":null}');
    });

    it("isPlainRecord takes an object, never null or an array", () => {
        expect(sdk.isPlainRecord({})).toBe(true);
        expect(sdk.isPlainRecord(Object.create(null))).toBe(true);
        expect(sdk.isPlainRecord(new Date(0))).toBe(true);
        for (const no of [null, undefined, [], "x", 1, true]) expect(sdk.isPlainRecord(no), String(no)).toBe(false);
    });
});

describe("the chunked log reader, from the package entry", () => {
    it("fetchLogsChunked reads a range in chunks of the default size, each range inclusive", async () => {
        const client = logClient();
        await sdk.fetchLogsChunked(client, {
            address: "0x0000000000000000000000000000000000000001", fromBlock: 0n, toBlock: 19_000n,
        });
        expect(client.getLogs.mock.calls.map(([query]) => [query.fromBlock, query.toBlock]))
            .toEqual([[0n, 9_499n], [9_500n, 18_999n], [19_000n, 19_000n]]);
    });
});
