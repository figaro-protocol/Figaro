/**
 * The inbox of relayed orders a test delivers into: the messaging service that
 * keeps each subscription's callback, and the provider that hands it to the
 * hooks under test. Around it, the wallet the hooks see, which a test sets,
 * and a chain that holds no order yet and on which no new event arrives.
 * Import it above the hooks under test.
 */
import type { ReactNode } from "react";
import { vi } from "vitest";
import { CHAIN_ID, CLIENT } from "./parties";
import { RuntimeServicesProvider } from "@/lib/data/runtimeServicesContext";
import type { RuntimeServices } from "@/lib/data/runtimeServices";

type Deliver = (payload: string, orderId: string) => Promise<void> | void;

/** One callback per open subscription. Empty it before each case. */
export const callbacks: Deliver[] = [];

export function makeServices(): RuntimeServices {
    return {
        catalog: {} as RuntimeServices["catalog"],
        evidenceTransport: {
            resolveFetchUrl: (uri: string) => `https://gateway.test/${uri}`,
        } as unknown as RuntimeServices["evidenceTransport"],
        handoffMessaging: {
            subscribeAnyCommitmentPayload: ({ callback }: { callback: Deliver }) => {
                callbacks.push(callback);
                return Promise.resolve(() => undefined);
            },
        } as unknown as RuntimeServices["handoffMessaging"],
        handoffPersistence: {} as RuntimeServices["handoffPersistence"],
    };
}

export function wrapper(services: RuntimeServices) {
    return function Wrapper({ children }: { children: ReactNode }) {
        return <RuntimeServicesProvider services={services}>{children}</RuntimeServicesProvider>;
    };
}

/** What `useAccount` and `useWalletClient` answer; each test sets them. */
export const useAccountMock = vi.fn();
export const useWalletClientMock = vi.fn();

vi.mock("wagmi", () => ({
    useAccount: () => useAccountMock(),
    useWalletClient: () => useWalletClientMock(),
    useChainId: () => CHAIN_ID,
    usePublicClient: () => CLIENT,
}));
// The order history the committed-order filter reads: no order is on-chain yet.
vi.mock("@/lib/core/indexer", () => ({
    getCoreEvents: async () => ({ events: { orderCommitted: [], orderResolved: [], processResolved: [] }, committedLogs: [] }),
}));
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));
