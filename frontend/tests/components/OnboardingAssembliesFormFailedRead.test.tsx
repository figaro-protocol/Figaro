/**
 * OnboardingAssembliesForm — a failed the list of keys (process design kind) read is never "nothing
 * to bind": the autosave does not run on it, so the seller's bindings in the
 * draft are never overwritten with `assemblies: []`.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";

const ADDRESS = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;
const BOUND = `0x${"ab".repeat(32)}` as const;

const mocks = vi.hoisted(() => ({
    update: vi.fn(),
    cachedGetContractEvents: vi.fn(),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => ADDRESS }));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    cachedGetContractEvents: (...a: unknown[]) => mocks.cachedGetContractEvents(...a),
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/contracts")>();
    return { ...actual, REGISTRY_CONTRACTS: { ...actual.REGISTRY_CONTRACTS, keyRegistry: "0x3333333333333333333333333333333333333333" }, getKeyRegistry: () => "0x3333333333333333333333333333333333333333" };
});
// The seller's saved draft: one assembly bound.
const ONBOARDING = {
    state: { assemblies: [{ bindingId: `binding:${ADDRESS}:${BOUND}`, subjectAddress: ADDRESS, processDesignHash: BOUND }] },
    loaded: true,
    subject: ADDRESS,
    update: mocks.update,
};
vi.mock("@/lib/registries/onboardingState", () => ({
    useOnboardingState: () => ONBOARDING,
    onboardingNextHref: () => "/next",
    onboardingPrevHref: () => "/prev",
}));
vi.mock("@/components/members/DisclosurePolicyEditor", () => ({ DisclosurePolicyEditor: () => null }));
vi.mock("@/components/members/ProfileClauseValues", () => ({ ProfileClauseValues: () => null }));
vi.mock("@/components/members/PinnedTokenNote", () => ({ PinnedTokenNote: () => null }));
vi.mock("@/components/members/AssemblyChoiceRow", () => ({ AssemblyChoiceRow: () => null }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true }) }));

import { OnboardingAssembliesForm } from "@/components/members/OnboardingAssembliesForm";

beforeEach(() => { mocks.update.mockReset(); mocks.cachedGetContractEvents.mockReset(); });

describe("OnboardingAssembliesForm — a failed registry read takes no action", () => {
    // The control: the same form over a read that answers does autosave, and
    // what it writes is the seller's binding as the draft held it.
    it("the read answers: the autosave writes the draft's binding back", async () => {
        mocks.cachedGetContractEvents.mockResolvedValue([]);
        render(<OnboardingAssembliesForm />);
        await waitFor(() => expect(mocks.update).toHaveBeenCalled());
        const written = mocks.update.mock.calls.at(-1)![0] as { assemblies: Array<{ processDesignHash: string; subjectAddress: string }> };
        expect(written.assemblies.map((b) => [b.subjectAddress, b.processDesignHash])).toEqual([[ADDRESS, BOUND]]);
    });

    it("the list of keys (process design kind) read fails: no autosave wipes the seller's bindings", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mocks.cachedGetContractEvents.mockRejectedValue(new Error("fetch failed: RPC unreachable"));
        render(<OnboardingAssembliesForm />);
        await waitFor(() => expect(mocks.cachedGetContractEvents).toHaveBeenCalled());
        await new Promise((r) => setTimeout(r, 30));
        const wiped = mocks.update.mock.calls.some(
            ([patch]) => Array.isArray((patch as { assemblies?: unknown[] }).assemblies)
                && (patch as { assemblies: unknown[] }).assemblies.length === 0,
        );
        expect(wiped).toBe(false);
        // The autosave waits for the read: nothing is written to the draft at all.
        expect(mocks.update).not.toHaveBeenCalled();
    });
});
