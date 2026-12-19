/**
 * The two key checks of `src/handoff/sealingKey.ts`: the one spelling of a
 * public key, and the pair a holder may keep.
 */
import { describe, expect, it } from "vitest";
import { isCanonicalPublicKey, isSealingKeyPair, sealingPublicKey } from "../src/handoff/sealingKey.js";

const PRIVATE_ONE = "0".repeat(63) + "1";
const PRIVATE_TEN = "0".repeat(63) + "a";
const PUBLIC_ONE = sealingPublicKey(PRIVATE_ONE);
const PUBLIC_TEN = sealingPublicKey(PRIVATE_TEN);

describe("sealing key — the one spelling of a public key", () => {
    it("is 1,216 bytes of lowercase hex", () => {
        expect(PUBLIC_ONE).toMatch(/^[0-9a-f]{2432}$/);
        expect(isCanonicalPublicKey(PUBLIC_ONE)).toBe(true);
        expect(isCanonicalPublicKey(PUBLIC_TEN)).toBe(true);
    });

    it("is false for every other spelling, and for a value that is no string", () => {
        for (const value of [PUBLIC_ONE.toUpperCase(), `0x${PUBLIC_ONE}`, PUBLIC_ONE.slice(2), `${PUBLIC_ONE}00`, undefined, Symbol("key"), new Uint8Array(1216)]) {
            expect(isCanonicalPublicKey(value)).toBe(false);
        }
    });

    it("is false when a coefficient of the ML-KEM half is not below 3329", () => {
        const rest = PUBLIC_ONE.slice(6);
        // Three bytes hold two coefficients: 3328 is the largest, 3329 is refused in either place.
        expect(isCanonicalPublicKey("000dd0" + rest)).toBe(true);
        expect(isCanonicalPublicKey("010dd0" + rest)).toBe(false);
        expect(isCanonicalPublicKey("001dd0" + rest)).toBe(false);
        // The last pair is checked; the 32-byte seed after it may hold any byte.
        expect(isCanonicalPublicKey(PUBLIC_ONE.slice(0, 2298) + "ffffff" + PUBLIC_ONE.slice(2304))).toBe(false);
        expect(isCanonicalPublicKey(PUBLIC_ONE.slice(0, 2304) + "ff".repeat(32) + PUBLIC_ONE.slice(2368))).toBe(true);
    });
});

describe("sealing key — the pair a holder may keep", () => {
    it("is true when the private half derives the public half, and false for another", () => {
        expect(isSealingKeyPair(PUBLIC_ONE, PRIVATE_ONE)).toBe(true);
        expect(isSealingKeyPair(PUBLIC_TEN, PRIVATE_TEN)).toBe(true);
        expect(isSealingKeyPair(PUBLIC_ONE, PRIVATE_TEN)).toBe(false);
        expect(isSealingKeyPair(PUBLIC_TEN, PRIVATE_ONE)).toBe(false);
    });

    it("is false for either half in another spelling, though it names the same key", () => {
        expect(isSealingKeyPair(PUBLIC_TEN.toUpperCase(), PRIVATE_TEN)).toBe(false);
        const bytes = new Uint8Array(32);
        bytes[31] = 10;
        for (const privateHalf of [bytes, PRIVATE_TEN.toUpperCase(), `0x${PRIVATE_TEN}`, PRIVATE_TEN.slice(2), 10n, Symbol("key")]) {
            expect(isSealingKeyPair(PUBLIC_TEN, privateHalf)).toBe(false);
        }
    });
});
