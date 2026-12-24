/**
 * /orders/view over a process read from the chain's own logs, with nothing
 * sent: every action hook of the page answers idle, the agreement bodies are
 * not witnessed, and the party transfer panel is not mounted (what it shows
 * is PartyTransferPanel.test.tsx's, where it mounts
 * OrderTimelinePartyTransfer.test.tsx's). Import it above the import of
 * `OrderTimelineView`. Unlike `./orderPageQuiet`, the panels of the page
 * mount.
 */
import { vi } from "vitest";

vi.mock("@/components/runtime/PartyTransferPanel", () => ({ PartyTransferPanel: () => null }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));
vi.mock("@/hooks/useProcessAgreements", () => ({ useProcessAgreements: () => new Map() }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true }) }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: { status: "present", value: [] } }) }));
// The token's metadata, as its contract answers.
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("./tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "TKN" }) }));
// The action hooks: nothing is sent.
vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false, approve: vi.fn(), refetchAllowance: vi.fn() }) }));
vi.mock("@/lib/core/useFigaroActions", () => ({ useFigaroActions: () => ({ resolveProcess: vi.fn(), hash: undefined, isPending: false }) }));
vi.mock("@/lib/core/useAttestationCoordinatorActions", () => ({
    useAttestationCoordinatorActions: () => ({ isPending: false, isConfirming: false, isSuccess: false, submitAttestation: vi.fn() }),
}));
vi.mock("@/lib/registries/useMembersRegistry", () => ({
    useRegisterMember: () => ({ register: vi.fn(), isPending: false, isConfirming: false, isSuccess: false }),
    useUpdateProfile: () => ({ updateProfile: vi.fn(), isPending: false, isConfirming: false, isSuccess: false }),
    useWithdrawDeposit: () => ({ withdraw: vi.fn(), isPending: false, isConfirming: false, isSuccess: false }),
    useWithdrawalCooldown: () => ({ data: 60n }),
}));
vi.mock("@/lib/semantic/createCapabilityExecutors", () => ({ createCapabilityExecutors: () => ({ executorCallbacks: {} }) }));
