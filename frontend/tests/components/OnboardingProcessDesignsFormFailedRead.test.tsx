/**
 * OnboardingProcessDesignsForm — a failed the list of keys (process design kind) read is never "nothing
 * to bind": the autosave does not run on it, so the seller's bindings in the
 * draft are never overwritten with `processDesignBindings: []`.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/mounted";
import "../support/clauseSpecsLoaded";
import { WALLET } from "../support/parties";
import { sellerBinding, wizardDraft } from "../support/onboardingDraft";
import { render, waitFor } from "@testing-library/react";

const BOUND = `0x${"ab".repeat(32)}` as const;

const mocks = vi.hoisted(() => ({
    update: vi.fn(),
    cachedGetContractEvents: vi.fn(),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET }));
vi.mock("@/lib/core/eventCache", async () => (await import("../support/historyViewMock")).contractEventsCacheMock((...a: unknown[]) => mocks.cachedGetContractEvents(...a)));
vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("../support/registryNet")).keyRegistryAt(await importOriginal<typeof import("@/lib/registries/contracts")>(), "0x3333333333333333333333333333333333333333"));
// The seller's saved draft: one process design bound.
const ONBOARDING = wizardDraft({ processDesignBindings: [sellerBinding(BOUND)] }, WALLET, mocks.update);
vi.mock("@/lib/registries/onboardingState", async () => (await import("../support/onboardingDraft")).onboardingStateAloneMock(() => ONBOARDING));
vi.mock("@/components/members/DisclosurePolicyEditor", () => ({ DisclosurePolicyEditor: () => null }));
vi.mock("@/components/members/ProfileClauseValues", () => ({ ProfileClauseValues: () => null }));
vi.mock("@/components/members/PinnedTokenNote", () => ({ PinnedTokenNote: () => null }));
vi.mock("@/components/members/ProcessDesignChoiceRow", () => ({ ProcessDesignChoiceRow: () => null }));

import { OnboardingProcessDesignsForm } from "@/components/members/OnboardingProcessDesignsForm";

beforeEach(() => { mocks.update.mockReset(); mocks.cachedGetContractEvents.mockReset(); });

describe("OnboardingProcessDesignsForm — a failed registry read takes no action", () => {
    // The control: the same form over a read that answers does autosave, and
    // what it writes is the seller's binding as the draft held it.
    it("the read answers: the autosave writes the draft's binding back", async () => {
        mocks.cachedGetContractEvents.mockResolvedValue([]);
        render(<OnboardingProcessDesignsForm />);
        await waitFor(() => expect(mocks.update).toHaveBeenCalled());
        const written = mocks.update.mock.calls.at(-1)![0] as { processDesignBindings: Array<{ processDesignHash: string; subjectAddress: string }> };
        expect(written.processDesignBindings.map((b) => [b.subjectAddress, b.processDesignHash])).toEqual([[WALLET, BOUND]]);
    });

    it("the list of keys (process design kind) read fails: no autosave wipes the seller's bindings", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mocks.cachedGetContractEvents.mockRejectedValue(new Error("fetch failed: RPC unreachable"));
        render(<OnboardingProcessDesignsForm />);
        await waitFor(() => expect(mocks.cachedGetContractEvents).toHaveBeenCalled());
        await new Promise((r) => setTimeout(r, 30));
        const wiped = mocks.update.mock.calls.some(
            ([patch]) => Array.isArray((patch as { processDesignBindings?: unknown[] }).processDesignBindings)
                && (patch as { processDesignBindings: unknown[] }).processDesignBindings.length === 0,
        );
        expect(wiped).toBe(false);
        // The autosave waits for the read: nothing is written to the draft at all.
        expect(mocks.update).not.toHaveBeenCalled();
    });
});
