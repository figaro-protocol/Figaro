/**
 * What the withdraw-gate tests stand in for "one in-flight order": a Core
 * with no batch verifier, an order scan that answers with no event, and the
 * SDK's fold naming the one order whatever the logs say. Factories for
 * `vi.mock`, each reached by `await import` inside the factory:
 *
 *     vi.mock("@/lib/core/contracts", async () => (await import("../support/withdrawGateNet")).gateContractsMock());
 *     vi.mock("@/lib/core/indexer", async () => (await import("../support/withdrawGateNet")).quietOrderScanMock());
 *     vi.mock("@figaro-protocol/sdk/derive", async (importOriginal) =>
 *         (await import("../support/withdrawGateNet")).oneInFlightOrderMock(await importOriginal<typeof import("@figaro-protocol/sdk/derive")>()));
 *
 * It imports none of the modules it stands in for. `noCoreEvents` and
 * `noCoreEventsRead` are the order history of a chain where nothing was
 * committed, for any test that answers `getCoreEvents` itself.
 */

/** The checkout hash of the one in-flight order. */
export const IN_FLIGHT_CHECKOUT = `0x${"cd".repeat(32)}` as const;

/** The order events of a chain where nothing was committed. */
export const noCoreEvents = () => ({ orderCommitted: [], orderResolved: [], processResolved: [] });

/** What `getCoreEvents` answers over that chain. */
export const noCoreEventsRead = () => ({ events: noCoreEvents(), committedLogs: [] });

export const gateContractsMock = () => ({
    CONTRACTS: { core: "0x2222222222222222222222222222222222222222", batchVerifier: "" },
});

/** The order scan answers; `oneInFlightOrderMock` names the one order. */
export const quietOrderScanMock = () => ({ getCoreEvents: async () => noCoreEventsRead() });

/** The SDK's fold with one in-flight order, whatever the logs say; `more`
 *  adds members to that order (its order hash). */
export function oneInFlightOrderMock<M extends object>(actual: M, more: Record<string, unknown> = {}) {
    return {
        ...actual,
        deriveInFlightOrders: () => [{ ...more, processId: `0x${"ab".repeat(32)}`, checkoutHash: IN_FLIGHT_CHECKOUT }],
    };
}
