/**
 * OnboardingCatalogForm — what a member may save.
 *
 * A member need not sell anything: a catalog step left blank continues with no
 * items, and a row started but left without a name or a price is refused, so a
 * half-typed item is never dropped silently.
 *
 * An item's price is written in the amount grammar (`isDecimalAmountString`).
 * A price outside it shows the reason under its input, and the submit names
 * the item and hands nothing to `onSave`, the caller's publish; a price in it
 * is published as written.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const ADDRESS = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => ADDRESS }));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/components/members/IpfsImageUpload", () => ({ IpfsImageUpload: () => null }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/lib/registries/assemblyChoices", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/assemblyChoices")>()),
    useAssemblyChoices: () => ({ read: { status: "present", value: [] } }),
}));
const TOKEN = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const STATE = {
    profile: { name: "Member", defaultTokenAddress: TOKEN, acceptedTokens: [{ address: TOKEN, symbol: "TKN" }] },
    assemblies: [],
};
vi.mock("@/lib/registries/onboardingState", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/onboardingState")>()),
    useOnboardingState: () => ({ state: STATE, loaded: true, subject: ADDRESS, update: vi.fn() }),
}));

import { OnboardingCatalogForm } from "@/components/members/OnboardingCatalogForm";

describe("OnboardingCatalogForm — no item is a catalog of none", () => {
    it("a blank step continues with no items", async () => {
        const onSave = vi.fn(async () => {});
        render(<OnboardingCatalogForm onSave={onSave} submitLabel="Save catalog" />);
        fireEvent.click(screen.getByRole("button", { name: "Save catalog" }));
        await waitFor(() => expect(onSave).toHaveBeenCalledWith([], "metric"));
        expect(screen.queryByText(/at least one item/i)).toBeNull();
    });

    it("a started row without a price is refused, not dropped", async () => {
        const onSave = vi.fn(async () => {});
        const { container } = render(<OnboardingCatalogForm onSave={onSave} submitLabel="Save catalog" />);
        const name = container.querySelector<HTMLInputElement>("input[type='text']")!;
        fireEvent.change(name, { target: { value: "Half-typed" } });
        fireEvent.click(screen.getByRole("button", { name: "Save catalog" }));
        expect(await screen.findByText(/name and a price/i)).toBeInTheDocument();
        expect(onSave).not.toHaveBeenCalled();
    });
});

function fillItem(container: HTMLElement, name: string, price: string) {
    const nameInput = container.querySelector<HTMLInputElement>("input[type='text']")!;
    fireEvent.change(nameInput, { target: { value: name } });
    fireEvent.change(screen.getByLabelText(/^Price/), { target: { value: price } });
}

describe("OnboardingCatalogForm — the price", () => {
    it("a price outside the grammar shows the reason under its input and publishes nothing", async () => {
        const onSave = vi.fn(async () => {});
        const { container } = render(<OnboardingCatalogForm onSave={onSave} submitLabel="Save catalog" />);
        fillItem(container, "Rivets", "1,000");
        const priceInput = screen.getByLabelText(/^Price/);
        const fieldError = document.getElementById(`${priceInput.id}-error`);
        expect(fieldError?.textContent).toMatch(/price must be a decimal amount in whole token units/);
        fireEvent.click(screen.getByRole("button", { name: "Save catalog" }));
        expect(await screen.findByText(/"Rivets": the price must be a decimal amount.*\(got "1,000"\)/)).toBeInTheDocument();
        expect(onSave).not.toHaveBeenCalled();
    });

    it("a price in the grammar shows no reason and is published as written", async () => {
        const onSave = vi.fn(async (_items: unknown[], _unit: unknown) => {});
        const { container } = render(<OnboardingCatalogForm onSave={onSave} submitLabel="Save catalog" />);
        fillItem(container, "Rivets", "0.25");
        const priceInput = screen.getByLabelText(/^Price/);
        expect(document.getElementById(`${priceInput.id}-error`)).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Save catalog" }));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave.mock.calls[0][0]).toMatchObject([{ name: "Rivets", price: "0.25" }]);
    });
});
