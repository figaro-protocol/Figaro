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
import { deferred } from "../support/readStates";

describe("useBusyAction", () => {
    it("raises busy while the action runs and returns its value", async () => {
        const { result } = renderHook(() => useBusyAction());
        const action = deferred<number>();
        let pending!: Promise<number | undefined>;
        act(() => {
            pending = result.current.run("never shown", () => action.promise);
        });
        expect(result.current.busy).toBe(true);
        await act(async () => {
            action.resolve(7);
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
        const action = deferred<unknown>();
        let pending!: Promise<unknown>;
        act(() => {
            pending = result.current.run(2, "Signing failed", () => action.promise);
        });
        expect(result.current.busyKey).toBe(2);
        await act(async () => {
            action.reject(new Error("the wallet refused"));
            expect(await pending).toBeUndefined();
        });
        expect(result.current.busyKey).toBeNull();
        expect(result.current.error).toContain("the wallet refused");
        await act(async () => {
            await result.current.run(0, "Signing failed", async () => "ok");
        });
        expect(result.current.error).toBeNull();
    });

    it("keeps each row's failure until that row acts again, and takes no line where the caller tells the throw", async () => {
        const { result } = renderHook(() => useKeyedBusyAction<string>());
        const refuse = async () => { throw new Error("the wallet refused"); };
        await act(async () => { await result.current.run("a", "Sending failed", refuse); });
        await act(async () => { await result.current.run("b", () => null, refuse); });
        expect(result.current.errors.get("a")).toContain("the wallet refused");
        expect(result.current.errors.has("b")).toBe(false);
        await act(async () => { await result.current.run("a", "Sending failed", async () => "ok"); });
        expect(result.current.errors.size).toBe(0);
    });
});
