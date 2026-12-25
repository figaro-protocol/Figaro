/**
 * /orders/view over the chain's own logs, where no attestation has been
 * filed and the seller has named no payout contract: the attestation log
 * reads empty and the payout hook is idle. Import it above the import of
 * `OrderTimelineView`. A test that fills the attestation log, or names a
 * payout contract, stands those two in itself and does not import this.
 */
import { vi } from "vitest";

vi.mock("@/lib/core/attestationIndexer", () => ({ getAttestationsByProcess: async () => [] }));
vi.mock("@/lib/composability/usePayoutRoutingActions", () => ({
    usePayoutRoutingActions: () => ({ routeTokenPayout: vi.fn(), isRouting: false, isAvailable: true }),
}));
