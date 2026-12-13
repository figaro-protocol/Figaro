// @vitest-environment jsdom
/**
 * The home page's figure of one order in its two states. Proves: the amounts
 * follow the `payment` prop through the SDK's bond arithmetic (a payment of
 * 100 draws bonds of 200; a payment of 7 draws 14), the closed state draws
 * the payment and what comes back, the open state draws neither and says
 * each bond stays locked, and the accessible title and description are bound
 * by aria-labelledby. Does not prove: the layout as rendered in a browser.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { BuyerSellerExchangeFigure } from "@/components/figures/BuyerSellerExchangeFigure";

afterEach(() => {
    cleanup();
});

describe("BuyerSellerExchangeFigure", () => {
    it("closed: each side locks twice the payment, the payment passes, and the bonds come back", () => {
        const { container } = render(<BuyerSellerExchangeFigure state="closed" />);
        const text = container.textContent ?? "";
        expect(text).toContain("locks 200");
        expect(text).toContain("pays 100");
        expect(text).toContain("gets 100 back");
        expect(text).toContain("gets 300 back");
        expect(text).toContain("its bond, plus the payment");
        expect(text).not.toContain("stays locked");
    });

    it("open: no payment passes and each bond stays locked until the buyer closes", () => {
        const { container } = render(<BuyerSellerExchangeFigure state="open" />);
        const text = container.textContent ?? "";
        expect(text).toContain("locks 200");
        expect(text).toContain("200 stays locked");
        expect(text).toContain("not paid yet");
        expect(text).toContain("until the buyer closes");
        expect(text).not.toContain("pays 100");
        expect(text).not.toContain("gets");
    });

    it("derives every amount from the payment prop", () => {
        const { container } = render(<BuyerSellerExchangeFigure state="closed" payment={7n} />);
        const text = container.textContent ?? "";
        expect(text).toContain("locks 14");
        expect(text).toContain("pays 7");
        expect(text).toContain("gets 7 back");
        expect(text).toContain("gets 21 back");
    });

    it("gives the two states distinct ids, bound by aria-labelledby", () => {
        const { container } = render(
            <>
                <BuyerSellerExchangeFigure state="closed" />
                <BuyerSellerExchangeFigure state="open" />
            </>,
        );
        const labels = Array.from(container.querySelectorAll("svg")).map((s) => s.getAttribute("aria-labelledby"));
        expect(labels).toEqual([
            "buyer-seller-exchange-closed-title buyer-seller-exchange-closed-desc",
            "buyer-seller-exchange-open-title buyer-seller-exchange-open-desc",
        ]);
        expect(container.querySelector("#buyer-seller-exchange-closed-title")?.textContent).toContain("Everyone delivers");
    });
});
