/**
 * The one stand-in for the event cache's view and second-reading exports that
 * the unit tests share, spread into a `vi.mock("@/lib/core/eventCache", …)`
 * factory beside the test's own scans:
 *
 *     vi.mock("@/lib/core/eventCache", async () => ({
 *         ...(await import("../support/historyViewMock")).historyViewMock(() => CLIENT),
 *         cachedGetLogs: (...a: unknown[]) => cachedGetLogsMock(...a),
 *     }));
 *
 * Every view opens on `client()`, the node a test answers point reads from;
 * no second reader is set, so no disagreement is ever found. The stand-in
 * names no endpoint and keeps no cursor, so no read scope is ever stated
 * (`coreReadScope`).
 */
const NONE: readonly never[] = [];

export function historyViewMock(client: () => unknown = () => undefined) {
    const view = () => ({ client: client() });
    return {
        openHistoryView: async () => view(),
        historyRead: async (read: { view?: unknown; ownAct?: boolean } = {}) => (read.view ? read : { ...read, view: view() }),
        historyDisagreements: () => NONE,
        subscribeHistoryDisagreements: () => () => undefined,
        scanServiceHost: () => null,
        scannedThrough: () => null,
    };
}
