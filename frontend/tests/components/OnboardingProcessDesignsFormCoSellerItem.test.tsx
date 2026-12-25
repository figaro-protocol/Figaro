/**
 * OnboardingProcessDesignsForm — the binding seller names, for each co-seller it
 * designates, one item from that co-seller's OWN catalog, chosen from a live
 * read of the catalog. A read that resolves empty or fails shows no list, and
 * the binding names no item.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/mounted";
import "../support/clauseSpecsLoaded";
import { WALLET } from "../support/parties";
import { sellerBinding, wizardDraft } from "../support/onboardingDraft";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const COURIER = "0x4444444444444444444444444444444444444444" as const;
const BOUND = `0x${"ab".repeat(32)}` as const;
const CLAUSE = `0x${"cd".repeat(32)}` as const;

const mocks = vi.hoisted(() => ({
    update: vi.fn(),
    catalogs: { read: { status: "pending" } as { status: string; value?: unknown } },
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET }));
const ONBOARDING = wizardDraft({ processDesignBindings: [sellerBinding(BOUND, { coSellerBindings: [{ clauseKey: CLAUSE, addresses: [COURIER] }] })] }, WALLET, mocks.update);
vi.mock("@/lib/registries/onboardingState", async () => (await import("../support/onboardingDraft")).onboardingStateAloneMock(() => ONBOARDING));
const CHOICES = vi.hoisted(() => ({
    read: {
        status: "present",
        value: [{ processDesignHash: `0x${"ab".repeat(32)}`, slug: "process-design-ab", state: "loaded", hydratedProcessDesign: {}, clauses: [] }],
    },
}));
vi.mock("@/lib/registries/processDesignChoices", () => ({
    useProcessDesignChoices: () => CHOICES,
    requiredCoSellerClauses: () => [`0x${"cd".repeat(32)}`],
}));
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => mocks.catalogs }));
vi.mock("@/components/members/ProfileClauseValues", () => ({ ProfileClauseValues: () => null }));
vi.mock("@/components/members/PinnedTokenNote", () => ({ PinnedTokenNote: () => null }));
vi.mock("@/components/members/ProcessDesignChoiceRow", () => ({
    ProcessDesignChoiceRow: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

import { OnboardingProcessDesignsForm } from "@/components/members/OnboardingProcessDesignsForm";

const COURIER_CATALOG = {
    address: COURIER,
    name: "Courier",
    items: [
        { id: "ride-short", name: "Short ride", price: "2", available: true },
        { id: "ride-long", name: "Long ride", price: "5", available: true },
        { id: "ride-night", name: "Night ride", price: "9", available: false },
    ],
};

const lastBinding = () => {
    const patches = mocks.update.mock.calls.map(([p]) => p as { processDesignBindings?: Array<{ coSellerBindings?: unknown[] }> });
    const last = patches.filter((p) => p.processDesignBindings).at(-1);
    return last?.processDesignBindings?.[0]?.coSellerBindings?.[0] as { addresses: string[]; itemIds?: Record<string, string> } | undefined;
};

describe("OnboardingProcessDesignsForm — naming a co-seller's item", () => {
    beforeEach(() => mocks.update.mockClear());

    it("lists the co-seller's offered items from the live read and records the one picked, keyed by its address", async () => {
        mocks.catalogs = { read: { status: "present", value: [COURIER_CATALOG] } };
        render(<OnboardingProcessDesignsForm />);
        const select = await screen.findByTestId(`co-seller-${CLAUSE}-item-${COURIER}`) as HTMLSelectElement;
        const options = Array.from(select.options).map((o) => o.textContent);
        expect(options).toEqual([
            "No item named: the co-seller's first available item prices the order",
            "Short ride (2)",
            "Long ride (5)",
        ]);
        fireEvent.change(select, { target: { value: "ride-long" } });
        await waitFor(() => expect(lastBinding()?.itemIds).toEqual({ [COURIER]: "ride-long" }));
        expect(lastBinding()?.addresses).toEqual([COURIER]);
    });

    it("a read with nothing to read shows no list, and the binding names no item", async () => {
        mocks.catalogs = { read: { status: "absent" } };
        render(<OnboardingProcessDesignsForm />);
        await screen.findByTestId(`co-seller-${CLAUSE}-input-0`);
        expect(screen.queryByTestId(`co-seller-${CLAUSE}-item-${COURIER}`)).toBeNull();
        await waitFor(() => expect(lastBinding()).toBeDefined());
        expect(lastBinding()?.itemIds).toBeUndefined();
    });

    it("a read that resolves with no item for the co-seller shows no list, and the binding names no item", async () => {
        mocks.catalogs = { read: { status: "present", value: [{ ...COURIER_CATALOG, items: [] }] } };
        render(<OnboardingProcessDesignsForm />);
        await screen.findByTestId(`co-seller-${CLAUSE}-input-0`);
        expect(screen.queryByTestId(`co-seller-${CLAUSE}-item-${COURIER}`)).toBeNull();
        await waitFor(() => expect(lastBinding()).toBeDefined());
        expect(lastBinding()?.itemIds).toBeUndefined();
    });
});
