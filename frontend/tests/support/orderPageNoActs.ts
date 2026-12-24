/**
 * /orders/view over a process read from the chain's own logs, with nothing
 * sent: every action hook of the page answers idle, the agreement bodies are
 * not witnessed, and the party transfer panel is not mounted (what it shows
 * is PartyTransferPanel.test.tsx's, where it mounts
 * OrderTimelinePartyTransfer.test.tsx's). Import it above the import of
 * `OrderTimelineView`. Unlike `./orderPageQuiet`, the panels of the page
 * mount. The reads beside the event cache are `./orderPageReads`.
 */
import { vi } from "vitest";
import "./orderPageReads";

vi.mock("@/components/runtime/PartyTransferPanel", () => ({ PartyTransferPanel: () => null }));
vi.mock("@/hooks/useProcessAgreements", () => ({ useProcessAgreements: () => new Map() }));
// The action hooks: nothing is sent.
vi.mock("@/lib/core/useFigaroActions", () => ({ useFigaroActions: () => ({ resolveProcess: vi.fn(), hash: undefined, isPending: false }) }));
vi.mock("@/lib/core/useAttestationCoordinatorActions", () => ({
    useAttestationCoordinatorActions: () => ({ isPending: false, isConfirming: false, isSuccess: false, submitAttestation: vi.fn() }),
}));
vi.mock("@/lib/semantic/createCapabilityExecutors", () => ({ createCapabilityExecutors: () => ({ executorCallbacks: {} }) }));
