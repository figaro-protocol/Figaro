/**
 * parseSendableToken — a typed amount a party can send, in base units.
 *
 * Proves: a positive figure is read at the token's decimals, trimmed; an
 * unread `decimals()`, an empty text, a text that is no number, and zero each
 * read as null, never as a stand-in amount.
 */
import { describe, expect, it } from "vitest";
import { parseSendableToken } from "@/lib/shared/utils";

describe("parseSendableToken", () => {
    it("reads a positive figure at the token's decimals", () => {
        expect(parseSendableToken(" 1.5 ", 6)).toBe(1_500_000n);
    });

    it("reads nothing it cannot send", () => {
        expect(parseSendableToken("1.5", undefined)).toBeNull();
        expect(parseSendableToken("   ", 6)).toBeNull();
        expect(parseSendableToken("abc", 6)).toBeNull();
        expect(parseSendableToken("0", 6)).toBeNull();
        expect(parseSendableToken("0.0000001", 6)).toBeNull();
    });
});
