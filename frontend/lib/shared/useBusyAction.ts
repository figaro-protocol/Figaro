"use client";

/**
 * useBusyAction — one user action at a time, with its in-flight flag and its
 * failure line.
 *
 * `run(failureMessage, action)` clears the last failure, raises `busy`, and
 * awaits `action`. A throw becomes `error` (the cause's own message, or
 * `failureMessage` when it carries none) and `run` resolves `undefined`;
 * `busy` drops either way. A surface renders `busy` on its button and
 * `error` beside it.
 *
 * useKeyedBusyAction is the same for a list of rows: `run(key, failure,
 * action)` holds the acting row's key in `busyKey` (null when none acts), so
 * the surface marks that row alone. A list with one failure line shows
 * `error`, the last run's failure; a list that tells each failure beside its
 * own row shows `errors`, where a row's failure stands until that row acts
 * again. `failure` is the failure message, or a function of the cause that
 * returns the line, or null when the throw is told another way.
 */

import { useCallback, useState } from "react";
import { extractErrorMessage } from "@/lib/shared/errors";

type Failure = string | ((cause: unknown) => string | null);

export function useKeyedBusyAction<K extends string | number | true>() {
    const [busyKey, setBusyKey] = useState<K | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [errors, setErrors] = useState<ReadonlyMap<K, string>>(new Map());
    const run = useCallback(async <R,>(key: K, failure: Failure, action: () => Promise<R>): Promise<R | undefined> => {
        const tell = (text: string | null) => {
            setError(text);
            setErrors((prev) => {
                const next = new Map(prev);
                if (text === null) next.delete(key);
                else next.set(key, text);
                return next;
            });
        };
        setBusyKey(key);
        tell(null);
        try {
            return await action();
        } catch (e) {
            tell(typeof failure === "string" ? extractErrorMessage(e, failure) : failure(e));
            return undefined;
        } finally {
            setBusyKey(null);
        }
    }, []);
    return { busyKey, error, errors, setError, run };
}

export function useBusyAction() {
    const { busyKey, error, setError, run: runKeyed } = useKeyedBusyAction<true>();
    const run = useCallback(
        <R,>(failureMessage: string, action: () => Promise<R>): Promise<R | undefined> => runKeyed(true, failureMessage, action),
        [runKeyed],
    );
    return { busy: busyKey !== null, error, setError, run };
}
