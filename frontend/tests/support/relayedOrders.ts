/**
 * The inbox of relayed orders a test delivers into: runtime services whose
 * messaging service keeps each subscription's callback in `callbacks`, for the
 * test to call with a serialized order. Constants and helpers only: importing
 * it registers no stand-in, and it imports no site module, so a `vi.mock`
 * factory may import it too:
 *
 *     vi.mock("@/lib/data/runtimeServicesContext", async () => {
 *         const services = (await import("../support/relayedOrders")).makeServices();
 *         return { useRuntimeServices: () => services };
 *     });
 */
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
