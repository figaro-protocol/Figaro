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
import { immutableWords, shortString } from "@/lib/shared/runtimeCode";
import fixture from "../../../test/fixtures/release-code-artifact.json";

const code = fixture.deployedBytecode.object as Hex;
const ranges = Object.values(fixture.deployedBytecode.immutableReferences).flat();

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
