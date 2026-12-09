/**
 * CartLineList — a line whose price the token cannot carry exactly
 * (`listedPriceInSmallestUnit` returns null) shows no figure, and the
 * subtotal shows none: a missing price is never read as zero, and a fraction
 * finer than the token's decimals is never rounded.
 */
import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { CartLineList } from "@/components/runtime/CartLineList";

const line = (price: string) => ({ catalogItemId: "i1", name: "Sample", price, quantity: 2 });

describe("CartLineList — an unpriceable line shows no figure", () => {
    it.each([
        ["a missing price", ""],
        ["a fraction finer than 6 decimals", "1.0000005"],
        ["a grouped figure", "1,000"],
    ])("%s: no line figure and no subtotal", (_case, price) => {
        render(<CartLineList items={[line(price)]} decimals={6} tokenSymbol="TKN" showSubtotal />);
        expect(screen.getByTestId("cart-line-i1").textContent).not.toMatch(/TKN/);
        expect(screen.getByTestId("cart-subtotal").textContent).toBe("");
    });
});
