"use client";

/**
 * useNetworkRead — the one way a hook reads network state when its inputs
 * change.
 *
 * `inputs` is the read's identity, compared as an effect's dependencies are
 * (`Object.is`, element by element); null means there is nothing to ask yet.
 * `load` runs once for each new identity and resolves to the read's state
 * (build it with `readNetwork` or `readNetworkDocument`, or return `ABSENT`
 * or `FAILED` itself). The hook returns:
 *
 *  - `pending` from the render the inputs change in until that load answers,
 *    and while `inputs` is null. An answer to earlier inputs is never shown
 *    for later ones, and a late answer never overwrites a newer one.
 *  - the load's own state after that. A load that rejects is `failed`: a
 *    failure never reads as an empty or absent answer.
 *
 * Every input must be stable across renders when unchanged, as an effect's
 * dependency must: an input rebuilt on every render never comes to rest. Name
 * a client by its chain id, not by the object.
 *
 * `reread` asks again for the same inputs when it changes (a watched event,
 * a refetch counter): the last answer stays shown until the new one arrives.
 */

import { useEffect, useState } from "react";
import { applyUntilCleanup, FAILED, PENDING, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";

export function useNetworkRead<T>(
    inputs: readonly unknown[] | null,
    load: () => Promise<NetworkRead<T>>,
    reread?: unknown,
): NetworkRead<T> {
    // One object for each identity of the inputs: an answer belongs to the
    // request it was asked under.
    const [request, setRequest] = useState<object>(() => ({}));
    const [answer, setAnswer] = useState<{ request: object; read: NetworkRead<T> } | null>(null);
    const changed = useDepsChanged([inputs === null, ...(inputs ?? [])]);
    if (changed) setRequest({});

    useEffect(() => {
        if (inputs === null) return;
        const asked: Promise<NetworkRead<T>> = Promise.resolve().then(load).catch((err) => {
            console.warn("[useNetworkRead] network read failed:", err);
            return FAILED;
        });
        return applyUntilCleanup(asked, (read) => setAnswer({ request, read }));
        // `inputs` and `load` are read through `request`, the inputs' identity.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [request, reread]);

    return inputs !== null && answer?.request === request ? answer.read : PENDING;
}
