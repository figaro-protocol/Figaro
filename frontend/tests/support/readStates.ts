/**
 * What the read-state tests of the pages share: the words a page uses only
 * for a read that failed, a registered member's registration, the wait
 * for the reads a render started, a promise a test settles by hand, and what
 * a hook's call returned or threw. Constants
 * and helpers only: importing it registers no stand-in.
 */
import { act } from "@testing-library/react";
import { present } from "@/lib/shared/networkRead";

/** A page says a read failed in one of these words, and in none of them otherwise. */
export const ERROR_TEXT = /\bfail(s|ed|ure)?\b|\berror\b|could ?n[o']t|unavailable|unable|unreachable/i;

/** The members registry's answer for a registered member. */
export const REGISTERED = present({ registered: true, metadataURI: "ipfs://QmProfile", registeredBlock: 1n });

/** Let the reads a render started, and the renders they cause, land. */
export async function flush() {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

/** Three turns of the microtask queue inside `act`: a resolved read and the render it causes land, with no timer run (for tests under fake timers). */
export const flushMicrotasks = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

/** One turn of the timer queue, outside `act`: the reads already started settle. */
export async function flushReads() {
    await new Promise((r) => setTimeout(r, 0));
}

/** Runs a hook's call inside `act` and answers what it returned, or what it threw. */
export async function acted<T>(run: () => Promise<T>): Promise<{ value?: T; caught?: unknown }> {
    let out: { value?: T; caught?: unknown } = {};
    await act(async () => {
        try { out = { value: await run() }; } catch (e) { out = { caught: e }; }
    });
    return out;
}

/** Runs a hook's call inside `act` and answers what it threw, or `undefined` when it threw nothing. */
export async function caught(run: () => Promise<unknown>): Promise<Error | undefined> {
    return (await acted(run)).caught as Error | undefined;
}

/** A promise the test settles by hand: a read still in flight until `resolve` or `reject` is called. */
export function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}
