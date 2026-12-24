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
 * `historyViewMock` beside a test's own scan, the whole of a
 * `vi.mock("@/lib/core/eventCache", …)` factory: every scan is answered by
 * `cachedGetLogs`, no receipt is read, and no new head arrives, so a watcher
 * scans once, at mount.
 *
 *     vi.mock("@/lib/core/eventCache", async () => (await import("../support/historyViewMock")).scanOnceCacheMock((...args) => cachedGetLogsMock(...args)));
 */
export function scanOnceCacheMock(cachedGetLogs: (...args: never[]) => unknown) {
    return {
        ...historyViewMock(),
        cachedGetLogs,
        cachedGetReceiptLogs: vi.fn(),
        watchScanHead: () => () => undefined,
    };
}

/** `scanOnceCacheMock` over the Core's logs alone: a scan of `core` answers
 *  `logs()` by event name and a scan of any other address answers nothing. */
export function coreLogsCacheMock(core: string, logs: () => Record<string, unknown[]>) {
    return scanOnceCacheMock(async (_chainId: number, opts: { address: string; eventName: string }) =>
        (opts.address.toLowerCase() === core ? (logs()[opts.eventName] ?? []) : []));
}

/** `historyViewMock` beside a test's own scan of contract events, the whole factory. */
export function contractEventsCacheMock(cachedGetContractEvents: (...args: never[]) => unknown) {
    return { ...historyViewMock(), cachedGetContractEvents };
}

/** Answers a test's scan stand-in as one contract's logs: a scan of `emitter`
 *  answers `logs` by event name, and a scan of any other address answers nothing. */
export function emitsFrom(scan: { mockImplementation: (answer: (...args: never[]) => unknown) => unknown }, emitter: string, logs: Record<string, unknown[]>) {
    scan.mockImplementation(async (_id: number, opts: { address: string; eventName: string }) =>
        opts.address.toLowerCase() === emitter.toLowerCase() ? (logs[opts.eventName] ?? []) : [],
    );
}
