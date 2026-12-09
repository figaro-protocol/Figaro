/**
 * The pure reading of runtime code the `/contracts` page compares with the
 * release's build (lib/shared/runtimeCode.ts).
 *
 * Each test names the change to the code it fails on.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { domainSeparator, toHex, type Address, type Hex } from "viem";
import { codeDigests, immutableWords, maskImmutables, shortString, splitMetadata } from "@/lib/shared/runtimeCode";
import fixture from "./__fixtures__/releaseCodeArtifact.json";

const code = fixture.deployedBytecode.object as Hex;
const ranges = Object.values(fixture.deployedBytecode.immutableReferences).flat();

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
    });
});

describe("codeDigests", () => {
    const entry = { immutables: [{ ranges }] };
    const tailAt = (code.length - 2) / 2 - 2 - 51;

    // Fails if maskedKeccak and executableKeccak are swapped, or one hash is computed for both.
    it("a changed metadata byte moves maskedKeccak and leaves executableKeccak", () => {
        const base = codeDigests(code, entry);
        const otherSource = codeDigests(withByte(code, tailAt + 10, byteAt(code, tailAt + 10) === "00" ? "01" : "00"), entry);
        expect(otherSource.executableKeccak).toBe(base.executableKeccak);
        expect(otherSource.maskedKeccak).not.toBe(base.maskedKeccak);
        expect(base.length).toBe((code.length - 2) / 2);
    });

    it("a changed instruction moves both", () => {
        const base = codeDigests(code, entry);
        const other = codeDigests(withByte(code, 0, "61"), entry);
        expect(other.executableKeccak).not.toBe(base.executableKeccak);
        expect(other.maskedKeccak).not.toBe(base.maskedKeccak);
    });

    // Fails if the immutables are not zeroed before hashing.
    it("an immutable's value moves neither", () => {
        const filled = ranges.reduce<Hex>((c, r) => `0x${c.slice(2, 2 + r.start * 2)}${"ab".repeat(r.length)}${c.slice(2 + (r.start + r.length) * 2)}`, code);
        expect(filled).not.toBe(code);
        expect(codeDigests(filled, entry)).toEqual(codeDigests(code, entry));
    });
});

describe("immutableWords", () => {
    // Fails if a word is read at the wrong offset or the wrong length.
    it("reads each copy of an immutable back out of the code", () => {
        const word = `0x${"00".repeat(12)}${"5f".repeat(20)}` as Hex;
        const placed = ranges.reduce<Hex>((c, r) => `0x${c.slice(2, 2 + r.start * 2)}${word.slice(2)}${c.slice(2 + (r.start + r.length) * 2)}`, code);
        expect(immutableWords(placed, ranges)).toEqual(ranges.map(() => word));
    });
});

describe("shortString", () => {
    // Fails if the length byte is dropped or the bytes are not left-aligned.
    it("stores the bytes from the left and their count in the last byte", () => {
        expect(shortString("FigaroCore")).toBe(`${toHex("FigaroCore")}${"00".repeat(21)}0a`);
        expect(shortString("3")).toBe(`0x33${"00".repeat(30)}01`);
    });

    it("refuses a string of 32 bytes, which ShortStrings keeps in storage", () => {
        expect(() => shortString("x".repeat(32))).toThrow(/at most 31/);
    });
});

describe("the EIP-712 immutables the page compares", () => {
    // The page recomputes `_cachedDomainSeparator` from `eip712Domain()` with
    // viem's own `domainSeparator`. The Core's domain is EIP712("FigaroCore", "3")
    // (src/core/kernel/FigaroCore.sol); the vector is the one the Solidity
    // parity test holds the Core to.
    const vectors = JSON.parse(readFileSync(path.resolve(__dirname, "../../../test/fixtures/eip712-vectors.json"), "utf8")) as {
        chainId: number; verifyingContract: Address; domainSeparator: Hex;
    };

    it("the separator recomputed from the Core's domain is the one the Core signs under", () => {
        expect(domainSeparator({ domain: { name: "FigaroCore", version: "3", chainId: vectors.chainId, verifyingContract: vectors.verifyingContract } }))
            .toBe(vectors.domainSeparator);
    });
});
