/**
 * The parts of /orders around a signed order that the tests of its rows do
 * not change, and the chain's committed orders, which they set. Import it
 * above the import of `OrdersList`:
 *
 *     import { ordersChain } from "../support/ordersListPage";
 *
 * The page views the connected wallet; the rest is `./ordersListQuiet`.
 */
import { vi } from "vitest";
import "./ordersListQuiet";

/** The order hashes the Core has committed, all on the direct path. Each test sets it. */
export const ordersChain = { committed: [] as string[] };

vi.mock("@/lib/core/indexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/indexer")>()),
    getCoreEvents: async () => {
        const events = { orderCommitted: ordersChain.committed.map((orderHash) => ({ orderHash })), orderResolved: [], processResolved: [] };
        return { events, committedLogs: [], byPath: [{ path: "direct", events }] };
    },
}));
vi.mock("@/lib/shared/viewedWallet", () => ({ useViewedWallet: (a: string | undefined) => a }));
