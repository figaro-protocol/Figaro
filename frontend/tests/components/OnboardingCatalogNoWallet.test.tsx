/**
 * `/members/catalog` with no wallet connected: the wallet signs, it is never a
 * login.
 *
 * The page reads the item fields each bound process design's clauses ask the catalog
 * for. The anonymous draft binds one registered process design; the registry read
 * answers it with the freight-class clause (its spec, from `clauses/`,
 * declares the catalog fills), and the page asks for those fields in the item
 * row. Nothing asks the visitor to connect.
 *
 * Stood in for: the wallet (none connected), the draft's storage, the
 * process design registry's answer, the image upload. The page, the form, the
 * clause-spec cache and the fill derivation are real.
 */
import React from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import "../support/mounted";
import { render, screen } from "@testing-library/react";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { MEMBER_DRAFT_PROFILE, wizardDraft } from "../support/onboardingDraft";

const m = vi.hoisted(() => ({
    design: `0x${"de".repeat(32)}`,
    clauseKey: "" as string,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/components/members/IpfsImageUpload", () => ({ IpfsImageUpload: () => null }));
vi.mock("@/lib/registries/processDesignChoices", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/processDesignChoices")>()),
    useProcessDesignChoices: () => ({
        read: { status: "present", value: [{ processDesignHash: m.design, clauses: [m.clauseKey], state: "loaded", name: "Freight" }] },
    }),
}));
vi.mock("@/lib/registries/onboardingState", async (importOriginal) =>
    (await import("../support/onboardingDraft")).onboardingStateMock(await importOriginal<typeof import("@/lib/registries/onboardingState")>(), () =>
        wizardDraft({ profile: MEMBER_DRAFT_PROFILE, processDesignBindings: [{ processDesignHash: m.design }] }, "anonymous")));

import OnboardingCatalogPage from "@/app/(app)/members/catalog/page";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";

describe("/members/catalog", () => {
    beforeAll(async () => {
        await primeClauseSpecs(["figaro-freight-class"]);
        m.clauseKey = keyOf("figaro-freight-class");
    });

    it("no wallet, read present: the item fields the bound process design's clause asks for show, and no prompt to connect stands in for them", async () => {
        render(<OnboardingCatalogPage />);
        expect(await screen.findByText("Item properties the process designs you bound ask for (all optional)")).toBeInTheDocument();
        expect(screen.getByText("Freight class")).toBeInTheDocument();
        // The group the wizard's read-state tests look for when a read gave nothing
        // (`MemberPagesReadStates.test.tsx`, `[data-testid$="-clauses"]`): present here, absent there.
        expect(document.querySelector('[data-testid$="-clauses"]')).not.toBeNull();
        for (const field of ["nmfcClass", "nmfcItem"]) {
            expect(document.querySelector(`[data-testid*="-clause-${m.clauseKey}-${field}"]`), field).not.toBeNull();
        }
        expect(screen.queryByText(CONNECT_PROMPT)).toBeNull();
    });
});
