/**
 * The two key checks of `src/handoff/sealingKey.ts`: the one spelling of a
 * public key, and the pair a holder may keep.
 */
import { describe, expect, it } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { isCanonicalPublicKey, isSealingKeyPair } from "../src/handoff/sealingKey.js";

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** The private keys 1 and 10, and the public key each derives. */
const PRIVATE_ONE = "0".repeat(63) + "1";
const PRIVATE_TEN = "0".repeat(63) + "a";
const PUBLIC_ONE = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const PUBLIC_TEN = "03a0434d9e47f3c86235477c7b1ae6ae5d3442d49b1943c2b752a68e2a47e247c7";

describe("sealing key — the one spelling of a public key", () => {
    it("is true for a compressed point in lowercase hex", () => {
        expect(isCanonicalPublicKey(PUBLIC_ONE)).toBe(true);
        expect(isCanonicalPublicKey(PUBLIC_TEN)).toBe(true);
    });

    it("is false for a well-spelled string that is no point of the curve", () => {
        // x = 5 has no y on secp256k1.
        expect(isCanonicalPublicKey("02" + "0".repeat(63) + "5")).toBe(false);
    });

    it("is false for a value that is no string, a symbol included", () => {
        expect(isCanonicalPublicKey(Symbol("key"))).toBe(false);
        expect(isCanonicalPublicKey(undefined)).toBe(false);
        expect(isCanonicalPublicKey(secp256k1.getPublicKey(PRIVATE_ONE, true))).toBe(false);
    });
});

describe("sealing key — the pair a holder may keep", () => {
    it("is true when the private half derives the public half", () => {
        expect(hex(secp256k1.getPublicKey(PRIVATE_ONE, true))).toBe(PUBLIC_ONE);
        expect(isSealingKeyPair(PUBLIC_ONE, PRIVATE_ONE)).toBe(true);
        expect(isSealingKeyPair(PUBLIC_TEN, PRIVATE_TEN)).toBe(true);
    });

    it("is false when the private half derives another public key, whichever sorts first", () => {
        expect(isSealingKeyPair(PUBLIC_ONE, PRIVATE_TEN)).toBe(false);
        expect(isSealingKeyPair(PUBLIC_TEN, PRIVATE_ONE)).toBe(false);
    });

    it("is false for a public half in another spelling", () => {
        expect(isSealingKeyPair(PUBLIC_TEN.toUpperCase(), PRIVATE_TEN)).toBe(false);
        expect(isSealingKeyPair(`0x${PUBLIC_ONE}`, PRIVATE_ONE)).toBe(false);
        expect(isSealingKeyPair(hex(secp256k1.getPublicKey(PRIVATE_ONE, false)), PRIVATE_ONE)).toBe(false);
    });

    it("is false for a private half that is no lowercase hex string, though it names the same key", () => {
        const bytes = new Uint8Array(32);
        bytes[31] = 10;
        expect(isSealingKeyPair(PUBLIC_TEN, bytes)).toBe(false);
        expect(isSealingKeyPair(PUBLIC_TEN, PRIVATE_TEN.toUpperCase())).toBe(false);
        expect(isSealingKeyPair(PUBLIC_TEN, 10n)).toBe(false);
        expect(isSealingKeyPair(PUBLIC_TEN, Symbol("key"))).toBe(false);
    });

    it("is false for a private half that is no scalar of the curve", () => {
        expect(isSealingKeyPair(PUBLIC_ONE, "0".repeat(64))).toBe(false);
        expect(isSealingKeyPair(PUBLIC_ONE, "f".repeat(64))).toBe(false);
    });
});
