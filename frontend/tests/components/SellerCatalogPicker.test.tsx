/**
 * SellerCatalogPicker: the unit beside a list price. Proves that it is the
 * symbol of the token the seller prices in, read from the token or declared
 * by the seller, and that with neither the price stands alone.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { SELLER, TOKEN } from "../support/parties";
import { fireEvent, render, screen } from "@testing-library/react";

const state = vi.hoisted(() => ({ onChain: undefined as string | undefined, declared: undefined as string | undefined }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: state.onChain }) }));
// The catalog lookup is the module's own; only the binding test is stood in for.
vi.mock("@/lib/registries/memberListing", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/memberListing")>()),
    bindsProcessDesign: () => true,
}));
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({
    useRegisteredCatalogs: () => ({ read: { status: "present", value: [{
        address: SELLER, defaultTokenAddress: TOKEN, acceptedTokens: [{ address: TOKEN, symbol: state.declared }],
        items: [{ id: "ride", name: "Ride", price: "12.5", available: true }],
    }] } }),
}));

import { SellerCatalogPicker } from "@/components/runtime/SellerCatalogPicker";

const shownPrice = () => {
    render(<SellerCatalogPicker processDesignHash={`0x${"ab".repeat(32)}`} onSelect={() => {}} />);
    fireEvent.change(screen.getByTestId("input-seller-address"), { target: { value: SELLER } });
    return screen.getByTestId("seller-catalog-list").textContent;
};

describe("SellerCatalogPicker: the unit beside a list price", () => {
    it.each([
        ["the token's own symbol", "EURC", "declared", "Ride12.5 EURC"],
        ["the declared symbol when the token answers none", undefined, "DECL", "Ride12.5 DECL"],
        ["no symbol when there is neither", undefined, undefined, "Ride12.5"],
    ])("is %s", (_name, onChain, declared, shown) => {
        state.onChain = onChain;
        state.declared = declared;
        expect(shownPrice()).toBe(shown);
    });
});
