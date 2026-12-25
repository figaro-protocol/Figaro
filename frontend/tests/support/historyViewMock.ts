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
import { toEventSelector, type AbiEvent } from "viem";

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

/**
 * `historyViewMock` beside a scan over a test's fixture logs, the whole
 * factory: a scan answers the logs of `logs()` that the address asked emitted
 * under the event asked, and no receipt holds a log. A test that brings the
 * heads itself gives its own `watchScanHead`; otherwise no new head arrives,
 * so a watcher scans once, at mount.
 *
 *     vi.mock("@/lib/core/eventCache", async () => (await import("../support/historyViewMock")).fixtureLogsCacheMock(() => chain.logs));
 */
export function fixtureLogsCacheMock(
    logs: () => readonly { address: string; topics: readonly string[] }[],
    watchScanHead: (onHead: (head: bigint) => void) => () => void = () => () => undefined,
) {
    return {
        ...historyViewMock(),
        cachedGetLogs: async (_chainId: number, opts: { address: string; event: unknown }) =>
            logs().filter((l) => l.address.toLowerCase() === opts.address.toLowerCase() && l.topics[0] === toEventSelector(opts.event as AbiEvent)),
        cachedGetReceiptLogs: async () => [],
        watchScanHead,
    };
}

/** `historyViewMock` beside a test's own scan of contract events, the whole factory. */
export function contractEventsCacheMock(cachedGetContractEvents: (...args: never[]) => unknown) {
    return { ...historyViewMock(), cachedGetContractEvents };
}

/** Answers a test's scan stand-in as one contract's logs: a scan of `emitter`
 *  answers `logs` by event name, and a scan of any other address answers nothing. */
export function emitsFrom(scan: { mockImplementation: (answer: (...args: never[]) => unknown) => unknown }, emitter: string, logs: Record<string, unknown[]>) {
    emitsFromEach(scan, { [emitter]: logs });
}

/** `emitsFrom` for several contracts at once: a scan of each address in
 *  `byEmitter` answers that contract's logs by event name. */
export function emitsFromEach(scan: { mockImplementation: (answer: (...args: never[]) => unknown) => unknown }, byEmitter: Record<string, Record<string, unknown[]>>) {
    const rows = new Map(Object.entries(byEmitter).map(([emitter, logs]) => [emitter.toLowerCase(), logs]));
    scan.mockImplementation(async (_id: number, opts: { address: string; eventName: string }) =>
        rows.get(opts.address.toLowerCase())?.[opts.eventName] ?? [],
    );
}
