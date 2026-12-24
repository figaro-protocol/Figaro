/**
 * useNetworkRead — the one way a hook reads network state when its inputs
 * change. It keeps the four states apart: pending until the load for the
 * current inputs answers, then the load's own state; a load that rejects is
 * `failed`, never empty or absent; an answer to earlier inputs is never shown
 * for later ones.
 */
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ABSENT, FAILED, PENDING, present, type NetworkRead } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

describe("useNetworkRead", () => {
    it("is pending until the load answers, then present with its value", async () => {
        const answer = deferred<NetworkRead<number[]>>();
        const { result } = renderHook(() => useNetworkRead(["a"], () => answer.promise));
        expect(result.current).toBe(PENDING);
        await act(async () => { answer.resolve(present([])); });
        expect(result.current).toEqual({ status: "present", value: [] });
    });

    it.each([
        ["absent", ABSENT],
        ["failed", FAILED],
    ])("passes the load's %s state through", async (_name, state) => {
        const { result } = renderHook(() => useNetworkRead<number>(["a"], async () => state));
        await waitFor(() => expect(result.current).toBe(state));
    });

    it("a load that rejects is failed, never absent or an empty value", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { result } = renderHook(() => useNetworkRead<number[]>(["a"], () => Promise.reject(new Error("endpoint down"))));
        await waitFor(() => expect(result.current).toBe(FAILED));
        warn.mockRestore();
    });

    it("a load that throws before it returns a promise is failed", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { result } = renderHook(() => useNetworkRead<number>(["a"], () => { throw new Error("no client"); }));
        await waitFor(() => expect(result.current).toBe(FAILED));
        warn.mockRestore();
    });

    it("asks nothing and stays pending while there are no inputs", async () => {
        const load = vi.fn(async () => present(1));
        const { result, rerender } = renderHook(({ inputs }: { inputs: readonly unknown[] | null }) => useNetworkRead(inputs, load), {
            initialProps: { inputs: null as readonly unknown[] | null },
        });
        await act(async () => {});
        expect(load).not.toHaveBeenCalled();
        expect(result.current).toBe(PENDING);
        rerender({ inputs: ["a"] });
        await waitFor(() => expect(result.current).toEqual(present(1)));
        expect(load).toHaveBeenCalledTimes(1);
        // The inputs taken away again: the earlier answer is not shown.
        rerender({ inputs: null });
        expect(result.current).toBe(PENDING);
    });

    it("is pending from the render the inputs change in, and never shows the earlier inputs' answer", async () => {
        const answers: Record<string, ReturnType<typeof deferred<NetworkRead<string>>>> = { a: deferred(), b: deferred() };
        const { result, rerender } = renderHook(({ key }: { key: string }) => useNetworkRead([key], () => answers[key].promise), {
            initialProps: { key: "a" },
        });
        await act(async () => { answers.a.resolve(present("for a")); });
        expect(result.current).toEqual(present("for a"));
        rerender({ key: "b" });
        expect(result.current).toBe(PENDING);
        await act(async () => { answers.b.resolve(present("for b")); });
        expect(result.current).toEqual(present("for b"));
    });

    it("a late answer to earlier inputs never overwrites the newer read", async () => {
        const answers: Record<string, ReturnType<typeof deferred<NetworkRead<string>>>> = { a: deferred(), b: deferred() };
        const { result, rerender } = renderHook(({ key }: { key: string }) => useNetworkRead([key], () => answers[key].promise), {
            initialProps: { key: "a" },
        });
        rerender({ key: "b" });
        await act(async () => { answers.b.resolve(present("for b")); });
        await act(async () => { answers.a.resolve(present("for a")); });
        expect(result.current).toEqual(present("for b"));
    });

    it("the same inputs rebuilt on a later render are not read again", async () => {
        const load = vi.fn(async () => present(1));
        const { result, rerender } = renderHook(() => useNetworkRead(["a", 1], load));
        await waitFor(() => expect(result.current).toEqual(present(1)));
        rerender();
        rerender();
        await act(async () => {});
        expect(load).toHaveBeenCalledTimes(1);
    });

    it("reread asks again for the same inputs and keeps the last answer until the new one arrives", async () => {
        const second = deferred<NetworkRead<number>>();
        let calls = 0;
        const load = () => (++calls === 1 ? Promise.resolve(present(1)) : second.promise);
        const { result, rerender } = renderHook(({ round }: { round: number }) => useNetworkRead(["a"], load, round), {
            initialProps: { round: 0 },
        });
        await waitFor(() => expect(result.current).toEqual(present(1)));
        rerender({ round: 1 });
        await act(async () => {});
        expect(calls).toBe(2);
        expect(result.current).toEqual(present(1));
        await act(async () => { second.resolve(FAILED); });
        expect(result.current).toBe(FAILED);
    });
});
