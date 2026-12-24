// @vitest-environment happy-dom
/**
 * useCopied: the one "copy, then say so for two seconds" state. A write the
 * browser refused never reads as copied; the line clears after two seconds;
 * an unmount clears the timer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useCopied } from "@/lib/shared/clipboard";

function clipboard(writeText: ((text: string) => Promise<void>) | undefined): void {
    Object.defineProperty(navigator, "clipboard", { value: writeText ? { writeText } : undefined, configurable: true });
}

describe("useCopied", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it("says copied for two seconds after a write that happened, then stops", async () => {
        const writeText = vi.fn(async () => {});
        clipboard(writeText);
        const { result } = renderHook(() => useCopied());
        expect(result.current.copied).toBe(false);
        let ok: boolean | undefined;
        await act(async () => { ok = await result.current.copy("the text"); });
        expect(ok).toBe(true);
        expect(writeText).toHaveBeenCalledWith("the text");
        expect(result.current.copied).toBe(true);
        act(() => { vi.advanceTimersByTime(1999); });
        expect(result.current.copied).toBe(true);
        act(() => { vi.advanceTimersByTime(1); });
        expect(result.current.copied).toBe(false);
    });

    it("never says copied after a write the browser refused, or with no Clipboard API", async () => {
        clipboard(async () => { throw new Error("denied"); });
        const { result } = renderHook(() => useCopied());
        let ok: boolean | undefined;
        await act(async () => { ok = await result.current.copy("x"); });
        expect(ok).toBe(false);
        expect(result.current.copied).toBe(false);
        clipboard(undefined);
        await act(async () => { ok = await result.current.copy("x"); });
        expect(ok).toBe(false);
        expect(result.current.copied).toBe(false);
    });

    it("a second copy restarts the two seconds", async () => {
        clipboard(async () => {});
        const { result } = renderHook(() => useCopied());
        await act(async () => { await result.current.copy("a"); });
        act(() => { vi.advanceTimersByTime(1500); });
        await act(async () => { await result.current.copy("b"); });
        act(() => { vi.advanceTimersByTime(1500); });
        expect(result.current.copied).toBe(true);
        act(() => { vi.advanceTimersByTime(500); });
        expect(result.current.copied).toBe(false);
    });

    it("an unmount clears the timer", async () => {
        clipboard(async () => {});
        const { result, unmount } = renderHook(() => useCopied());
        await act(async () => { await result.current.copy("a"); });
        expect(vi.getTimerCount()).toBe(1);
        unmount();
        expect(vi.getTimerCount()).toBe(0);
    });
});
