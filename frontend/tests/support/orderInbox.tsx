/**
 * The inbox of relayed orders a test delivers into: the messaging service that
 * keeps each subscription's callback, and the provider that hands it to the
 * hooks under test.
 */
import type { ReactNode } from "react";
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
