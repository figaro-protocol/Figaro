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
import { computeCheckoutHash, type Agreement, type Commitment, type Hex } from "@figaro-protocol/sdk";
import { SIGNED_SENT_STORAGE_KEY } from "@/lib/checkout/signedUnsentOrders";
import "./ordersListQuiet";
import { CHAIN_ID, TOKEN } from "./parties";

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

/** The tab's sent copies for `address` on the test chain, as stored. */
export const sentCopiesOf = (address: string): Record<string, string> =>
    (JSON.parse(sessionStorage.getItem(SIGNED_SENT_STORAGE_KEY) ?? "{}") as Record<string, Record<string, string>>)[`${CHAIN_ID}:${address.toLowerCase()}`] ?? {};

/** An order of 7 base units from `seller` to `buyer` under one clause, due at 2,000,000,000: its agreement and the commitment a party signs. */
export function notedOrder(buyer: Hex, seller: Hex, salt: bigint): { agreement: Agreement; commitment: Commitment } {
    const agreement: Agreement = {
        version: "a1",
        buyer,
        seller,
        clauses: [{ clause: `0x${"0a".repeat(32)}`, data: { note: "deliver by noon" } }],
    };
    return {
        agreement,
        commitment: {
            processId: `0x${"00".repeat(32)}`,
            buyer,
            seller,
            token: TOKEN,
            payment: 7n,
            runningTotal: 7n,
            checkoutHash: computeCheckoutHash(agreement),
            salt,
            commitDeadline: 2_000_000_000n,
        },
    };
}
