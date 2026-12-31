/**
 * /orders/view over a process read from the chain's own logs: what the page
 * reads beside the event cache, and the two write hooks no test of the page
 * sends through (the bond approval and the members registry). Import it above
 * the import of `OrderTimelineView`. A test that sends nothing at all imports
 * `./orderPageNoActs`, which stands on this.
 */
import { vi } from "vitest";
import "./clauseSpecsLoaded";

vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: { status: "present", value: [] } }) }));
// The token's metadata, as its contract answers.
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("./tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "TKN" }) }));
vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false, approve: vi.fn(), refetchAllowance: vi.fn() }) }));
vi.mock("@/lib/registries/useMembersRegistry", () => ({
    useRegisterMember: () => ({ register: vi.fn(), isPending: false, isConfirming: false, isSuccess: false }),
    useUpdateProfile: () => ({ updateProfile: vi.fn(), isPending: false, isConfirming: false, isSuccess: false }),
    useWithdrawDeposit: () => ({ withdraw: vi.fn(), callFor: () => undefined, isPending: false, isConfirming: false, isSuccess: false }),
    useWithdrawalCooldown: () => ({ data: 60n }),
}));
