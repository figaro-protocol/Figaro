/**
 * useBusyAction — one user action at a time, its in-flight flag and its
 * failure line.
 *
 * Proves: `busy` is raised while the action runs and dropped after; the
 * action's value is returned; a throw becomes `error` (the cause's message)
 * and `run` resolves undefined; the next run clears the last failure.
 */
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useBusyAction, useKeyedBusyAction } from "@/lib/shared/useBusyAction";

describe("useBusyAction", () => {
    it("raises busy while the action runs and returns its value", async () => {
        const { result } = renderHook(() => useBusyAction());
        let release!: (value: number) => void;
        let pending!: Promise<number | undefined>;
        act(() => {
            pending = result.current.run("never shown", () => new Promise<number>((resolve) => { release = resolve; }));
        });
        expect(result.current.busy).toBe(true);
        await act(async () => {
            release(7);
            expect(await pending).toBe(7);
        });
        expect(result.current.busy).toBe(false);
        expect(result.current.error).toBeNull();
    });

    it("turns a throw into the failure line and clears it on the next run", async () => {
        const { result } = renderHook(() => useBusyAction());
        await act(async () => {
            const value = await result.current.run("Request failed.", async () => {
                throw new Error("the channel closed");
            });
            expect(value).toBeUndefined();
        });
        expect(result.current.busy).toBe(false);
        expect(result.current.error).toContain("the channel closed");
        await act(async () => {
            await result.current.run("Request failed.", async () => "ok");
        });
        expect(result.current.error).toBeNull();
    });
});

describe("useKeyedBusyAction", () => {
    it("holds the acting row's key while it runs, and one failure line for the list", async () => {
        const { result } = renderHook(() => useKeyedBusyAction<number>());
        let fail!: (cause: Error) => void;
        let pending!: Promise<unknown>;
        act(() => {
            pending = result.current.run(2, "Signing failed", () => new Promise((_, reject) => { fail = reject; }));
        });
        expect(result.current.busyKey).toBe(2);
        await act(async () => {
            fail(new Error("the wallet refused"));
            expect(await pending).toBeUndefined();
        });
        expect(result.current.busyKey).toBeNull();
        expect(result.current.error).toContain("the wallet refused");
        await act(async () => {
            await result.current.run(0, "Signing failed", async () => "ok");
        });
        expect(result.current.error).toBeNull();
    });
});
