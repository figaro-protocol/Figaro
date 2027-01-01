import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { contentRetryDelayMs } from "@/lib/shared/ipfsService";

import { fetchHydratedProcessDesignMock, loadErrorMock, publishedMock } from "../support/publishedDesigns";
import { useProcessDesignChoices } from "@/lib/registries/processDesignChoices";
import { deferred, flushMicrotasks } from "../support/readStates";

const EVENT = {
    slug: "process-design-fresh", registeredBy: "0xA", processDesignHash: "0x1", contentURI: "ipfs://fresh", blockNumber: 2n,
};
const PROCESS_DESIGN = { processDesign: { name: "Containerized import chain", agreements: [], processDesignClauses: {} }, agreements: {} };


/** One stable read reference: the hook keys its effects on its identity. */
const PUBLISHED_READ = { status: "present", value: [EVENT] };
const rows = (r: { read: { status: string; value?: unknown[] } }) => (r.read.status === "present" ? r.read.value! : null);

describe("useProcessDesignChoices — a process design the gateway has not served yet is re-read, not abandoned, and is no row until it loads", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        publishedMock.mockReturnValue({ read: PUBLISHED_READ, refetch: vi.fn() });
        fetchHydratedProcessDesignMock.mockReset();
        loadErrorMock.mockReset();
        loadErrorMock.mockReturnValue(undefined);
    });
    afterEach(() => { vi.useRealTimers(); });

    it("is no row while unserved, then appears named from the re-read without a reload", async () => {
        fetchHydratedProcessDesignMock.mockResolvedValueOnce(null).mockResolvedValueOnce(PROCESS_DESIGN);
        const { result } = renderHook(() => useProcessDesignChoices());
        await flushMicrotasks();
        expect(rows(result.current)).toEqual([]);
        expect(fetchHydratedProcessDesignMock).toHaveBeenCalledTimes(1);

        await act(async () => { vi.advanceTimersByTime(contentRetryDelayMs(0)); });
        await flushMicrotasks();
        expect(fetchHydratedProcessDesignMock).toHaveBeenCalledTimes(2);
        expect(rows(result.current)?.[0]).toMatchObject({ state: "loaded", name: "Containerized import chain" });

        // Loaded: no further re-reads.
        await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
        await flushMicrotasks();
        expect(fetchHydratedProcessDesignMock).toHaveBeenCalledTimes(2);
    });

    it("a process design that was served and is not the one its root anchors is never re-read — and is never a row", async () => {
        fetchHydratedProcessDesignMock.mockResolvedValue(null);
        loadErrorMock.mockReturnValue("integrity failure at ipfs://fresh: the document is not the process design the root anchors");
        const { result } = renderHook(() => useProcessDesignChoices());
        await flushMicrotasks();
        expect(rows(result.current)).toEqual([]);
        expect(fetchHydratedProcessDesignMock).toHaveBeenCalledTimes(1);
        await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
        await flushMicrotasks();
        expect(fetchHydratedProcessDesignMock).toHaveBeenCalledTimes(1);
    });

    it("keeps the schedule while unserved and stops on unmount", async () => {
        fetchHydratedProcessDesignMock.mockResolvedValue(null);
        const { unmount } = renderHook(() => useProcessDesignChoices());
        await flushMicrotasks();
        expect(fetchHydratedProcessDesignMock).toHaveBeenCalledTimes(1);
        for (let attempt = 0; attempt < 3; attempt++) {
            await act(async () => { vi.advanceTimersByTime(contentRetryDelayMs(attempt)); });
            await flushMicrotasks();
            expect(fetchHydratedProcessDesignMock).toHaveBeenCalledTimes(attempt + 2);
        }
        unmount();
        await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
        await flushMicrotasks();
        expect(fetchHydratedProcessDesignMock).toHaveBeenCalledTimes(4);
    });

    it("asks nothing more when the list is left while a read is in flight, whatever that read answers", async () => {
        const read = deferred<unknown>();
        fetchHydratedProcessDesignMock.mockReturnValue(read.promise);
        const { unmount } = renderHook(() => useProcessDesignChoices());
        await flushMicrotasks();
        unmount();
        read.reject(new Error("no gateway answered"));
        await flushMicrotasks();
        await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
        await flushMicrotasks();
        expect(fetchHydratedProcessDesignMock).toHaveBeenCalledTimes(1);
    });
});
