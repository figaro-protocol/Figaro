/**
 * A gateway that takes the connection and never answers, and a clock on which
 * every time limit is reached at once, so no test waits a real one.
 */
import { vi } from "vitest";

/** A `fetch` that settles only when its signal aborts. */
export const silentFetch = (_url: string, init?: RequestInit): Promise<Response> =>
    new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason));
    });

/** Makes each `AbortSignal.timeout` abort at once, and returns the limits asked for, in milliseconds. */
export function limitsReachedAtOnce(): number[] {
    const limits: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        limits.push(ms);
        return AbortSignal.abort(new DOMException("no answer in time", "TimeoutError"));
    });
    return limits;
}
