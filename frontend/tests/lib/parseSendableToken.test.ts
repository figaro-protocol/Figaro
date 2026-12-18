/**
 * parseSendableToken — a typed amount a party can send, in base units.
 *
 * Proves: a positive figure is read at the token's decimals, trimmed; an
 * unread `decimals()`, an empty text, a text that is no number, and zero each
 * read as null, never as a stand-in amount; an amount finer than the token is
 * refused, never rounded; and a refused text is told to the party that typed it.
 */
import { describe, expect, it } from "vitest";
import { parseSendableToken, typedAmountRefusal } from "@/lib/shared/typedAmount";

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

    it("refuses an amount finer than the token, and reads trailing zeros as nothing", () => {
        expect(parseSendableToken("1.0000006", 6)).toBeNull();
        expect(parseSendableToken("1.50000000", 6)).toBe(1_500_000n);
    });
});

describe("typedAmountRefusal", () => {
    it("says what to enter for each text parseSendableToken refuses", () => {
        for (const typed of ["abc", "0", "1,000", "-1", "1.0000006"]) {
            expect(typedAmountRefusal(typed, 6), typed).toContain("at most 6 decimal places");
        }
    });

    it("says nothing while nothing is typed, the decimals are unread, or the amount is accepted", () => {
        expect(typedAmountRefusal("  ", 6)).toBeNull();
        expect(typedAmountRefusal("abc", undefined)).toBeNull();
        expect(typedAmountRefusal("1.5", 6)).toBeNull();
    });
});
