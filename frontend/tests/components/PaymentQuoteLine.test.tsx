/**
 * PaymentQuoteLine — beside the payment at checkout, what the venue of the
 * page's swap coordinator quotes for buying exactly the payment's amount of
 * the process's token with the token this browser names on `/endpoints`.
 *
 * The real reader runs (`quotePaymentInToken` → `quoteFundingInput`); the
 * venue is stood in where the router is probed (`detectSwapVenue`), so the
 * venue's exact-output quote is asked with the quote token as input and the
 * process's token as output, for the payment. The quote token's symbol and
 * decimals are read from the token (`useTokenSymbol`, `useTokenDecimals`).
 * With no token named, the same token, no venue, no price or a failed read,
 * nothing at all is shown.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const PROCESS_TOKEN = "0x00000000000000000000000000000000000000d2";
const QUOTE_TOKEN = "0x00000000000000000000000000000000000000e5";
const ROUTER = "0x00000000000000000000000000000000000000d0";

const V = vi.hoisted(() => ({
    venue: "present" as "present" | "none" | "no-price" | "throws",
    asked: [] as Array<{ tokenIn: string; tokenOut: string; amountOut: bigint }>,
    symbol: "QTE" as string | undefined,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: (address: string) => ({ data: address ? V.symbol : undefined }) }));
vi.mock("@/lib/core/useTokenDecimals", () => ({
    default: (address?: string) => ({ decimals: address ? 6 : undefined, ready: !!address, loading: false }),
}));
vi.mock("@/lib/composability/swapVenue", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/composability/swapVenue")>()),
    detectSwapVenue: async () => {
        if (V.venue === "none") return null;
        return {
            kind: "uniswap-v3",
            router: ROUTER,
            slippageBps: 100,
            async quote(tokenIn: string, tokenOut: string, amountOut: bigint) {
                V.asked.push({ tokenIn, tokenOut, amountOut });
                if (V.venue === "throws") throw new Error("read failed");
                if (V.venue === "no-price") return null;
                return { amountIn: 12_340_000n, route: () => "0x" };
            },
        };
    },
}));

import { PaymentQuoteLine } from "@/app/(app)/s/checkout/_components/PaymentQuoteLine";
import { writeQuoteTokenSetting } from "@/lib/composability/quoteTokenSetting";

const PAYMENT = 5n * 10n ** 18n;

async function settle() {
    await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    V.venue = "present";
    V.asked = [];
    V.symbol = "QTE";
});

describe("PaymentQuoteLine — a quote of the payment in the token this browser names", () => {
    it("shows the venue's quote for buying exactly the payment, with the quote token's symbol, the venue and its router", async () => {
        writeQuoteTokenSetting(QUOTE_TOKEN);
        render(<PaymentQuoteLine token={PROCESS_TOKEN} amount={PAYMENT} router={ROUTER} />);
        expect((await screen.findByTestId("checkout-payment-quote-figure")).textContent).toBe("12.34");
        expect(screen.getByTestId("checkout-payment-quote-symbol").textContent).toBe("QTE");
        expect(screen.getByTestId("checkout-payment-quote-router").textContent).toBe(ROUTER);
        const line = screen.getByTestId("checkout-payment-quote").textContent ?? "";
        expect(line).toMatch(/^Quote: buying the payment's amount with QTE takes about 12\.34 QTE, as quoted now by the uniswap-v3 venue at /);
        expect(line).toMatch(/not the payment's worth\.$/);
        expect(line).not.toMatch(/\$|USD|fiat|bond/i);
        expect(V.asked).toEqual([{ tokenIn: QUOTE_TOKEN, tokenOut: PROCESS_TOKEN, amountOut: PAYMENT }]);
    });

    it("shows nothing while no token is named in this browser, and asks no venue", async () => {
        const { container } = render(<PaymentQuoteLine token={PROCESS_TOKEN} amount={PAYMENT} router={ROUTER} />);
        await settle();
        expect(container).toBeEmptyDOMElement();
        expect(V.asked).toEqual([]);
    });

    it("shows nothing when the router answers as no venue", async () => {
        writeQuoteTokenSetting(QUOTE_TOKEN);
        V.venue = "none";
        const { container } = render(<PaymentQuoteLine token={PROCESS_TOKEN} amount={PAYMENT} router={ROUTER} />);
        await settle();
        expect(container).toBeEmptyDOMElement();
    });

    it("shows nothing when the venue gives no price for the pair", async () => {
        writeQuoteTokenSetting(QUOTE_TOKEN);
        V.venue = "no-price";
        const { container } = render(<PaymentQuoteLine token={PROCESS_TOKEN} amount={PAYMENT} router={ROUTER} />);
        await waitFor(() => expect(V.asked).toHaveLength(1));
        await settle();
        expect(container).toBeEmptyDOMElement();
    });

    it("shows nothing when the quote's read fails: no dash, no zero", async () => {
        writeQuoteTokenSetting(QUOTE_TOKEN);
        V.venue = "throws";
        const { container } = render(<PaymentQuoteLine token={PROCESS_TOKEN} amount={PAYMENT} router={ROUTER} />);
        await waitFor(() => expect(V.asked).toHaveLength(1));
        await settle();
        expect(container).toBeEmptyDOMElement();
    });

    it("shows nothing when the quote token's symbol does not read", async () => {
        writeQuoteTokenSetting(QUOTE_TOKEN);
        V.symbol = undefined;
        const { container } = render(<PaymentQuoteLine token={PROCESS_TOKEN} amount={PAYMENT} router={ROUTER} />);
        await waitFor(() => expect(V.asked).toHaveLength(1));
        await settle();
        expect(container).toBeEmptyDOMElement();
    });

    it("shows nothing when the payment is in the quote token itself, or no router is read yet", async () => {
        writeQuoteTokenSetting(QUOTE_TOKEN);
        const same = render(<PaymentQuoteLine token={QUOTE_TOKEN} amount={PAYMENT} router={ROUTER} />);
        await settle();
        expect(same.container).toBeEmptyDOMElement();
        same.unmount();
        const unread = render(<PaymentQuoteLine token={PROCESS_TOKEN} amount={PAYMENT} router={null} />);
        await settle();
        expect(unread.container).toBeEmptyDOMElement();
        expect(V.asked).toEqual([]);
    });
});
