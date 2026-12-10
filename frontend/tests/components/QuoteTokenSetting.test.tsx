/**
 * QuoteTokenSetting — the place on `/endpoints` where a visitor names the
 * token the checkout quotes the payment in, one per chain, kept in this
 * browser. The build names none.
 *
 * Before an address is accepted the card says, in order, what naming it
 * does: a quote of the payment only, never the payment's worth, never a
 * bond. The page checks the address on the chain it reads (code, answers to
 * `symbol()` and `decimals()`); a refusal shows its reason and stores
 * nothing, and a token that answers is shown with its symbol before it is
 * named.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const GOOD = `0x${"e5".repeat(20)}`;
const SILENT = `0x${"c4".repeat(20)}`;
const EMPTY = `0x${"e4".repeat(20)}`;

const client = {
    chain: { id: 31337 },
    getCode: async ({ address }: { address: string }) => (address.toLowerCase() === EMPTY ? undefined : "0x6080"),
    readContract: async ({ address, functionName }: { address: string; functionName: "symbol" | "decimals" }) => {
        if (address.toLowerCase() !== GOOD) throw new Error("execution reverted");
        return functionName === "symbol" ? "QTE" : 6;
    },
};

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => client }));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));

import { QuoteTokenSetting } from "@/components/runtime/QuoteTokenSetting";
import { readQuoteTokenSetting } from "@/lib/composability/quoteTokenSetting";

async function check(address: string) {
    fireEvent.click(screen.getByTestId("quote-token-change"));
    fireEvent.change(screen.getByTestId("quote-token-input"), { target: { value: address } });
    await act(async () => { fireEvent.click(screen.getByTestId("quote-token-check")); });
}

beforeEach(() => {
    cleanup();
    window.localStorage.clear();
});

describe("QuoteTokenSetting — the token the checkout quotes the payment in", () => {
    it("with none named, says the checkout shows no quote", () => {
        render(<QuoteTokenSetting />);
        expect(screen.getByTestId("quote-token-current").textContent).toBe("No token is named in this browser for this chain, so the checkout shows no quote of the payment.");
    });

    it("says before naming that the figure is a quote of the payment, not its worth, and never of a bond", () => {
        render(<QuoteTokenSetting />);
        fireEvent.click(screen.getByTestId("quote-token-change"));
        const text = screen.getByTestId("quote-token-before").textContent ?? "";
        expect(text).toMatch(/It is not what the payment is worth/);
        expect(text).toMatch(/never for a bond/);
        expect(text).not.toMatch(/\$|USD|fiat/);
    });

    it("refuses an address with no code, and one that does not answer as a token, storing nothing", async () => {
        render(<QuoteTokenSetting />);
        await check(EMPTY);
        expect(screen.getByTestId("quote-token-refused").textContent).toBe("No contract code is at this address on the connected chain.");
        fireEvent.click(screen.getByTestId("quote-token-cancel"));
        await check(SILENT);
        expect(screen.getByTestId("quote-token-refused").textContent).toBe("This contract does not answer symbol() and decimals(), so it does not answer as a token.");
        expect(readQuoteTokenSetting()).toBeNull();
    });

    it("shows a token that answers with its symbol, and names it in a second step", async () => {
        render(<QuoteTokenSetting />);
        await check(GOOD);
        expect(screen.getByTestId("quote-token-answers-symbol").textContent).toBe("QTE");
        expect(readQuoteTokenSetting()).toBeNull();
        fireEvent.click(screen.getByTestId("quote-token-save"));
        expect(readQuoteTokenSetting()?.toLowerCase()).toBe(GOOD);
        expect(screen.getByTestId("quote-token-current-address").textContent?.toLowerCase()).toBe(GOOD);
        fireEvent.click(screen.getByTestId("quote-token-clear"));
        expect(readQuoteTokenSetting()).toBeNull();
    });
});
