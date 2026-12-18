/**
 * SellerCatalogPicker: the unit beside a list price. Proves that it is the
 * symbol of the token the seller prices in, read from the token or declared
 * by the seller, and that with neither the price stands alone.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const SELLER = "0x2222222222222222222222222222222222222222";
const TOKEN = "0x3333333333333333333333333333333333333333";
const state = vi.hoisted(() => ({ onChain: undefined as string | undefined, declared: undefined as string | undefined }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: state.onChain }) }));
vi.mock("@/lib/registries/memberListing", () => ({ bindsAssembly: () => true }));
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

afterEach(cleanup);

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
