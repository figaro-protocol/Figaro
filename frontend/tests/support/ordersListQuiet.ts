/**
 * The parts of /orders no test of the page changes: it is mounted, connects
 * no wallet, finds no member listing, and watches a chain on which no new
 * event arrives. Import it right after vitest, above the import of
 * `OrdersList`; `./ordersListPage` stands on it and adds the chain's
 * committed orders.
 *
 * The two stand-ins each test of the page gives its own wallet or inbox are
 * factories here, reached from an async factory as Vitest hoists `vi.mock`:
 *
 *     vi.mock("wagmi", async () => (await import("../support/ordersListQuiet")).ordersListWagmiMock({ address: () => m.address }));
 *     vi.mock("@/lib/checkout/orderPendingSellerSignature", async (importOriginal) =>
 *         (await import("../support/ordersListQuiet")).nothingPendingMock(await importOriginal()));
 */
import { vi } from "vitest";
import "./mounted";
import { wagmiMock, type WagmiMockOptions } from "./wagmiMock";

vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => () => undefined }));
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: { status: "absent" } }) }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));

/** `wagmiMock` for /orders: a row's token read is unanswered, nothing is watched, and the disconnect does nothing. `extra` adds what a test's rows read beside. */
export function ordersListWagmiMock(options: WagmiMockOptions, extra: Record<string, unknown> = {}) {
    return wagmiMock(options, {
        useReadContract: () => ({ data: undefined, isLoading: false }),
        useWatchContractEvent: () => undefined,
        useDisconnect: () => ({ disconnect: () => undefined }),
        ...extra,
    });
}

/** The real pending-signature module, with no order pending this wallet's signature and an inbox that holds what `inbox` answers (nothing by default). */
export function nothingPendingMock<M extends object>(actual: M, inbox: () => unknown[] = () => []) {
    return {
        ...actual,
        usePendingSellerSignature: () => ({ pending: [], dismiss: () => undefined }),
        useCommitmentPayloadInbox: () => ({ entries: inbox(), status: "listening", error: null, unopenedSealed: [] }),
    };
}

/** `nothingPendingMock` with the one order `ready` answers, when it answers one, pending this wallet's submission while the chain read says it is not committed. */
export function readyPendingMock<M extends typeof import("@/lib/checkout/orderPendingSellerSignature")>(actual: M, ready: () => unknown) {
    const quiet = nothingPendingMock(actual);
    return {
        ...quiet,
        usePendingSellerSignature: (awaits: unknown) => {
            const { isUncommitted } = actual.useIsUncommitted();
            const order = ready() as Parameters<typeof isUncommitted>[0] | null;
            return awaits === actual.awaitsMyBroadcast && order && isUncommitted(order)
                ? { pending: [order], dismiss: () => undefined }
                : quiet.usePendingSellerSignature();
        },
    };
}
