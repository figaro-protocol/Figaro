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
 * useKeyedBusyAction is the same for a list of rows that share one failure
 * line: `run(key, failureMessage, action)` holds the acting row's key in
 * `busyKey` (null when none acts), so the surface marks that row alone.
 */

import { useCallback, useState } from "react";
import { extractErrorMessage } from "@/lib/shared/errors";

export function useKeyedBusyAction<K>() {
    const [busyKey, setBusyKey] = useState<K | null>(null);
    const [error, setError] = useState<string | null>(null);
    const run = useCallback(async <R,>(key: K, failureMessage: string, action: () => Promise<R>): Promise<R | undefined> => {
        setBusyKey(key);
        setError(null);
        try {
            return await action();
        } catch (e) {
            setError(extractErrorMessage(e, failureMessage));
            return undefined;
        } finally {
            setBusyKey(null);
        }
    }, []);
    return { busyKey, error, setError, run };
}

export function useBusyAction() {
    const { busyKey, error, setError, run: runKeyed } = useKeyedBusyAction<true>();
    const run = useCallback(
        <R,>(failureMessage: string, action: () => Promise<R>): Promise<R | undefined> => runKeyed(true, failureMessage, action),
        [runKeyed],
    );
    return { busy: busyKey !== null, error, setError, run };
}
