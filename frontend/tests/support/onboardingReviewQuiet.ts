/**
 * `OnboardingReview` with what its words do not depend on stood in: the draft
 * is `review.state`, set by the test; the publish hook is idle and hands a
 * click to `review.publish`, a spy the test may answer; no image loads. The
 * members registry answers `review.registration` for a connected wallet's
 * registration (with no wallet that read has no subject and stays pending),
 * `review.deposit` for the registration stake, and a cooldown of 60 seconds.
 * A test file states its own wallet.
 */
import { vi } from "vitest";

/** A read not yet answered, one stable object. */
const UNANSWERED = { status: "pending" };

export const review = {
    state: {} as Record<string, unknown>,
    publish: vi.fn(),
    /** The registration read of the connected wallet: pending until a test answers it. */
    registration: UNANSWERED as unknown,
    /** The registry's registration stake, read: 0.01 of the native token until a test says otherwise. */
    deposit: { status: "present", value: 10n ** 16n } as unknown,
};

/** A draft with every step filled and no process design bound. */
export const FILLED_DRAFT = {
    profile: { name: "Seller", defaultTokenAddress: "0x0000000000000000000000000000000000000001" },
    processDesignBindings: [] as unknown[],
    catalog: { items: [{ id: "i", name: "Item", description: "", price: "1", available: true }] },
};

vi.mock("@/lib/registries/onboardingState", () => ({
    useOnboardingState: () => ({ state: review.state, clear: vi.fn() }),
    onboardingStepLabel: (s: string) => s,
}));
vi.mock("@/lib/registries/usePublishMemberProfile", () => ({
    usePublishMemberProfile: () => ({ publish: (...a: unknown[]) => review.publish(...a), isPending: false, isConfirming: false, isSuccess: false, error: null }),
}));
vi.mock("@/components/shared/ContentImage", () => ({ ContentImage: () => null }));
vi.mock("@/lib/registries/useMembersRegistry", () => ({
    // The hooks' real shapes: `{ read }` for the registration, a read for the deposit.
    useMemberProfile: (address: string | undefined) => ({ read: address ? review.registration : UNANSWERED, refetch: () => undefined }),
    useRegistrationDeposit: () => review.deposit,
    useWithdrawalCooldown: () => ({ data: 60n }),
}));
