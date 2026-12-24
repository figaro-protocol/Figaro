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
import { vi } from "vitest";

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

/**
 * `historyViewMock` beside the Core's logs alone, the whole of a
 * `vi.mock("@/lib/core/eventCache", …)` factory: a scan of `core` answers
 * `logs()` by event name and a scan of any other address answers nothing. No
 * new head arrives, so a watcher scans once, at mount.
 *
 *     vi.mock("@/lib/core/eventCache", async () => (await import("../support/historyViewMock")).coreLogsCacheMock(CORE, () => net.logs));
 */
export function coreLogsCacheMock(core: string, logs: () => Record<string, unknown[]>) {
    return {
        ...historyViewMock(),
        cachedGetLogs: async (_chainId: number, opts: { address: string; eventName: string }) =>
            (opts.address.toLowerCase() === core ? (logs()[opts.eventName] ?? []) : []),
        cachedGetReceiptLogs: vi.fn(),
        watchScanHead: () => () => undefined,
    };
}
