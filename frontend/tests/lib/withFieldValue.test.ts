/**
 * withFieldValue. Proves that a cleared field leaves the content as if it had
 * never been filled, whatever kind of empty value the form reports.
 */
import { describe, expect, it } from "vitest";
import { withFieldValue } from "@/lib/checkout/checkoutDerivations";

describe("withFieldValue", () => {
    it("leaves nothing of a cleared field", () => {
        for (const empty of [undefined, null, "", [], {}]) {
            expect(withFieldValue({ a: "x", b: 1 }, "a", empty)).toEqual({ b: 1 });
        }
    });

    it("sets a value, zero and false among them, and changes no input", () => {
        const before = { a: "x" };
        expect(withFieldValue(before, "b", 0)).toEqual({ a: "x", b: 0 });
        expect(withFieldValue(undefined, "c", false)).toEqual({ c: false });
        expect(before).toEqual({ a: "x" });
    });
});
