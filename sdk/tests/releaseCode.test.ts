/**
 * The pure reading of runtime code the scripts and the website compare with a
 * release's build (src/releaseCode.ts).
 *
 * Each test names the change to the code it fails on.
 */
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { maskImmutables, splitMetadata } from "../src/index.js";
import fixture from "../../test/fixtures/release-code-artifact.json" with { type: "json" };
import { upperHex } from "./hex.js";

const code = fixture.deployedBytecode.object as Hex;

/** Replace the byte at `at` with `value`. */
const withByte = (hex: Hex, at: number, value: string): Hex =>
    `0x${hex.slice(2, 2 + at * 2)}${value}${hex.slice(2 + at * 2 + 2)}`;
const byteAt = (hex: Hex, at: number) => hex.slice(2 + at * 2, 2 + at * 2 + 2);

describe("maskImmutables", () => {
    // Fails if start+length is off by one either way, or if the mask is skipped.
    it("zeroes exactly the bytes of each range and no other", () => {
        const ones = `0x${"ff".repeat(10)}` as Hex;
        expect(maskImmutables(ones, [{ start: 2, length: 3 }, { start: 8, length: 1 }]))
            .toBe(`0x${"ffff"}${"000000"}${"ffffff"}${"00"}${"ff"}`);
    });

    it("refuses a range outside the code, since a partial mask hashes other bytes", () => {
        expect(() => maskImmutables(`0x${"ff".repeat(4)}`, [{ start: 2, length: 3 }])).toThrow(/outside 4 bytes/);
    });
});

describe("splitMetadata", () => {
    // Fails if the two length bytes are read little-endian, or the tail is not found.
    it("reads the tail of a real build: the ipfs multihash and solc 0.8.39", () => {
        const split = splitMetadata(code);
        expect(split).not.toBeNull();
        expect(split!.solc).toBe("0.8.39");
        expect(fixture.compiler.startsWith(`${split!.solc}+`)).toBe(true);
        expect(split!.ipfs).toMatch(/^0x1220[0-9a-f]{64}$/);
        expect(`${split!.body}${split!.cbor.slice(2)}0033`).toBe(code.toLowerCase());
    });

    // Fails if the parser accepts a map that is not the two-entry ipfs/solc map.
    it("refuses a CBOR map of another size, another key or another length", () => {
        const tailAt = (code.length - 2) / 2 - 2 - 51;
        expect(byteAt(code, tailAt)).toBe("a2");
        expect(splitMetadata(withByte(code, tailAt, "a3"))).toBeNull();
        expect(splitMetadata(withByte(code, tailAt + 2, "71"))).toBeNull(); // "ipfs" → "qpfs"
        expect(splitMetadata(withByte(code, (code.length - 2) / 2 - 1, "34"))).toBeNull();
        expect(splitMetadata(`0x${code.slice(2, -4)}`)).toBeNull();
        expect(splitMetadata("0x")).toBeNull();
        // Shorter than the tail's stated length, another compiler key, a longer version.
        expect(splitMetadata("0x0033")).toBeNull();
        expect(splitMetadata(withByte(code, tailAt + 42, "78"))).toBeNull();
        expect(splitMetadata(withByte(code, tailAt + 47, "44"))).toBeNull();
    });

    it("reads uppercase hex as the same code", () => {
        expect(splitMetadata(upperHex(code))).toEqual(splitMetadata(code));
    });
});
