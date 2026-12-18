import { describe, expect, it } from "vitest";
import { quoteRefusal } from "@/lib/checkout/orderCommitmentFlow";
import { FIGARO_ERROR_MESSAGES, ZERO_PAYMENT_MESSAGE } from "@/lib/shared/errors";

describe("quoteRefusal — the one check a seller's quote passes before it is sent", () => {
    it("refuses a zero quote in the words the Core's ZeroPayment refusal is shown in", () => {
        expect(quoteRefusal(0n, 100n)).toBe(ZERO_PAYMENT_MESSAGE);
        expect(FIGARO_ERROR_MESSAGES.ZeroPayment).toBe(ZERO_PAYMENT_MESSAGE);
    });
    it("refuses a quote above the buyer's ceiling", () => {
        expect(quoteRefusal(101n, 100n)).toMatch(/above the buyer's ceiling/);
    });
    it("passes one unit and the ceiling itself", () => {
        expect(quoteRefusal(1n, 100n)).toBeNull();
        expect(quoteRefusal(100n, 100n)).toBeNull();
    });
});
