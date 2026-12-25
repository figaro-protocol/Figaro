import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { contentRetryDelayMs } from "@/lib/shared/ipfsService";

const fetchHydratedAssemblyMock = vi.fn();
const publishedMock = vi.fn();
const loadErrorMock = vi.fn<(hash: string) => string | undefined>(() => undefined);
vi.mock("@/lib/registries/useProcessRegistry", () => ({
    usePublishedAssemblies: () => publishedMock(),
    fetchHydratedAssembly: (...args: unknown[]) => fetchHydratedAssemblyMock(...args),
    getAssemblyLoadError: (hash: string) => loadErrorMock(hash),
}));

import { useAssemblyChoices } from "@/lib/registries/assemblyChoices";
import { flushMicrotasks } from "../support/readStates";

const EVENT = {
    slug: "asm-fresh", registeredBy: "0xA", processDesignHash: "0x1", contentURI: "ipfs://fresh", blockNumber: 2n,
};
const ASSEMBLY = { assembly: { name: "Containerized import chain", agreements: [], processClauses: {} }, agreements: {} };


/** One stable read reference: the hook keys its effects on its identity. */
const PUBLISHED_READ = { status: "present", value: [EVENT] };
const rows = (r: { read: { status: string; value?: unknown[] } }) => (r.read.status === "present" ? r.read.value! : null);

describe("useAssemblyChoices — a assembly the gateway has not served yet is re-read, not abandoned, and is no row until it loads", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        publishedMock.mockReturnValue({ read: PUBLISHED_READ, refetch: vi.fn() });
        fetchHydratedAssemblyMock.mockReset();
        loadErrorMock.mockReset();
        loadErrorMock.mockReturnValue(undefined);
    });
    afterEach(() => { vi.useRealTimers(); });

    it("is no row while unserved, then appears named from the re-read without a reload", async () => {
        fetchHydratedAssemblyMock.mockResolvedValueOnce(null).mockResolvedValueOnce(ASSEMBLY);
        const { result } = renderHook(() => useAssemblyChoices());
        await flushMicrotasks();
        expect(rows(result.current)).toEqual([]);
        expect(fetchHydratedAssemblyMock).toHaveBeenCalledTimes(1);

        await act(async () => { vi.advanceTimersByTime(contentRetryDelayMs(0)); });
        await flushMicrotasks();
        expect(fetchHydratedAssemblyMock).toHaveBeenCalledTimes(2);
        expect(rows(result.current)?.[0]).toMatchObject({ state: "loaded", name: "Containerized import chain" });

        // Loaded: no further re-reads.
        await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
        await flushMicrotasks();
        expect(fetchHydratedAssemblyMock).toHaveBeenCalledTimes(2);
    });

    it("a assembly that was served and is not the one its root anchors is never re-read — and is never a row", async () => {
        fetchHydratedAssemblyMock.mockResolvedValue(null);
        loadErrorMock.mockReturnValue("integrity failure at ipfs://fresh: the document is not the assembly the root anchors");
        const { result } = renderHook(() => useAssemblyChoices());
        await flushMicrotasks();
        expect(rows(result.current)).toEqual([]);
        expect(fetchHydratedAssemblyMock).toHaveBeenCalledTimes(1);
        await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
        await flushMicrotasks();
        expect(fetchHydratedAssemblyMock).toHaveBeenCalledTimes(1);
    });

    it("keeps the schedule while unserved and stops on unmount", async () => {
        fetchHydratedAssemblyMock.mockResolvedValue(null);
        const { unmount } = renderHook(() => useAssemblyChoices());
        await flushMicrotasks();
        expect(fetchHydratedAssemblyMock).toHaveBeenCalledTimes(1);
        for (let attempt = 0; attempt < 3; attempt++) {
            await act(async () => { vi.advanceTimersByTime(contentRetryDelayMs(attempt)); });
            await flushMicrotasks();
            expect(fetchHydratedAssemblyMock).toHaveBeenCalledTimes(attempt + 2);
        }
        unmount();
        await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
        await flushMicrotasks();
        expect(fetchHydratedAssemblyMock).toHaveBeenCalledTimes(4);
    });
});
