// @vitest-environment jsdom
/**
 * The figure of one process with several sellers. Proves: each seller's bond
 * is twice the running total at its order, through the SDK's arithmetic (the
 * payments 100, 50 and 30 draw bonds of 200, 300 and 360, and what comes back
 * is 300, 350 and 390); the buyer locks twice each payment (360) and gets its
 * bonds back less the payments (180); other payments draw other amounts; and
 * the accessible title and description are bound by aria-labelledby. Does not
 * prove: the layout as rendered in a browser.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ProcessExchangeFigure } from "@/components/figures/ProcessExchangeFigure";

afterEach(() => {
    cleanup();
});

describe("ProcessExchangeFigure", () => {
    it("draws each seller's bond as twice the running total, and what each party gets back", () => {
        const { container } = render(<ProcessExchangeFigure />);
        const text = container.textContent ?? "";
        for (const s of ["locks 360", "gets 180 back", "pays 100", "pays 50", "pays 30"]) expect(text).toContain(s);
        for (const s of ["locks 200", "locks 300", "2 × 150", "2 × 180", "gets 300 back", "gets 350 back", "gets 390 back"]) expect(text).toContain(s);
        expect(container.querySelectorAll("circle")).toHaveLength(6);
    });

    it("follows the payments it is given", () => {
        const { container } = render(<ProcessExchangeFigure payments={[7n, 3n]} />);
        const text = container.textContent ?? "";
        for (const s of ["locks 20", "gets 10 back", "locks 14", "2 × 10", "gets 21 back", "gets 23 back"]) expect(text).toContain(s);
        expect(text).not.toContain("locks 360");
    });

    it("binds its title and description for a screen reader", () => {
        const { container } = render(<ProcessExchangeFigure />);
        const svg = container.querySelector("svg");
        const ids = (svg?.getAttribute("aria-labelledby") ?? "").split(" ");
        expect(ids.length).toBe(2);
        for (const id of ids) expect(container.querySelector(`#${id}`)).not.toBeNull();
    });
});
