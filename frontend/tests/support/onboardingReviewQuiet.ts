/**
 * `OnboardingReview` with what its words do not depend on stood in: the draft
 * is `review.state`, set by the test; the publish hook is idle; no image loads.
 * A test file states its own wallet and its own registry reads.
 */
import { vi } from "vitest";

export const review = { state: {} as Record<string, unknown> };

/** A draft with every step filled and no process design bound. */
export const FILLED_DRAFT = {
    profile: { name: "Seller", defaultTokenAddress: "0x0000000000000000000000000000000000000001" },
    assemblies: [] as unknown[],
    catalog: { items: [{ id: "i", name: "Item", description: "", price: "1", available: true }] },
};

vi.mock("@/lib/registries/onboardingState", () => ({
    useOnboardingState: () => ({ state: review.state, clear: vi.fn() }),
    onboardingStepLabel: (s: string) => s,
}));
vi.mock("@/lib/registries/usePublishMemberProfile", () => ({
    usePublishMemberProfile: () => ({ publish: vi.fn(), isPending: false, isConfirming: false, isSuccess: false, error: null }),
}));
vi.mock("@/components/shared/ContentImage", () => ({ ContentImage: () => null }));
