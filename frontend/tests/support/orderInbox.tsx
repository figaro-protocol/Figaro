/**
 * What stands around the inbox of relayed orders (`support/relayedOrders`,
 * which `support/servicesWrapper` hands to the hooks under test): the wallet
 * the hooks see, which a test sets, and a chain that holds no order yet and
 * on which no new event arrives. Import it above the hooks under test.
 */
import { vi } from "vitest";

/** What `useAccount` and `useWalletClient` answer; each test sets them. */
export const useAccountMock = vi.fn();
export const useWalletClientMock = vi.fn();

vi.mock("wagmi", async () => (await import("./wagmiMock")).wagmiMock({}, {
    useAccount: () => useAccountMock(),
    useWalletClient: () => useWalletClientMock(),
}));
// The order history the committed-order filter reads: no order is on-chain yet.
vi.mock("@/lib/core/indexer", async () => (await import("./withdrawGateNet")).quietOrderScanMock());
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));
