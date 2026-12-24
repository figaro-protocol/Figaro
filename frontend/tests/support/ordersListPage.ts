/**
 * The parts of /orders around a signed order that the tests of its rows do
 * not change, and the chain's committed orders, which they set. Import it
 * above the import of `OrdersList`:
 *
 *     import { ordersChain } from "../support/ordersListPage";
 *
 * The page is mounted, views the connected wallet, finds no member listing,
 * and watches a chain on which no new event arrives.
 */
import { vi } from "vitest";

/** The order hashes the Core has committed, all on the direct path. Each test sets it. */
export const ordersChain = { committed: [] as string[] };

vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => () => undefined }));
vi.mock("@/lib/core/indexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/indexer")>()),
    getCoreEvents: async () => {
        const events = { orderCommitted: ordersChain.committed.map((orderHash) => ({ orderHash })), orderResolved: [], processResolved: [] };
        return { events, committedLogs: [], byPath: [{ path: "direct", events }] };
    },
}));
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/shared/viewedWallet", () => ({ useViewedWallet: (a: string | undefined) => a }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: { status: "absent" } }) }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));
