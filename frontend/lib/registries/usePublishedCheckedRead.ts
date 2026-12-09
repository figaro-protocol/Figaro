"use client";

/**
 * usePublishedCheckedRead — a read of the members registry that is checked
 * against the process designs published on the list of keys under the process design kind (the registry
 * is the authority; a member's profile only claims its bindings).
 *
 * The read is `absent` with no configured registry. While the
 * the list of keys (process design kind) read is pending, absent or failed, so is this one: the unchecked
 * list is never rendered, and a failed the list of keys (process design kind) read never rejects
 * every member. Once the published hashes are present, `load` runs with them
 * (lowercased) and its answer lands unless the inputs changed first; a throw
 * is `failed`.
 *
 * `deps` are the caller's own inputs to `load`; a change re-reads. `read`:
 * the caller's `HistoryReadOptions`, which `load` receives and the published
 * scan takes.
 */

import { useEffect, useState } from "react";
import { useChainId } from "wagmi";
import { usePublishedAssemblies } from "@/lib/registries/useProcessRegistry";
import { ABSENT, PENDING, applyUntilCleanup, readNetwork, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import type { HistoryReadOptions } from "@/lib/core/eventCache";

export function usePublishedCheckedRead<T>(
    label: string,
    configured: boolean,
    load: (chainId: number, publishedHashes: Set<string>, history: HistoryReadOptions) => Promise<T>,
    deps: readonly unknown[],
    history: { ownAct?: boolean } = {},
): NetworkRead<T> {
    const ownAct = history.ownAct === true;
    const [read, setRead] = useState<NetworkRead<T>>(PENDING);
    const chainId = useChainId();
    const { read: publishedAssemblies } = usePublishedAssemblies(undefined, { ownAct });

    // The reads that end without a fetch are set during render, on the
    // render the inputs change (`useDepsChanged`); the effect fetches only.
    const inputsChanged = useDepsChanged([chainId, publishedAssemblies, ...deps]);
    if (inputsChanged) {
        if (!configured) setRead(ABSENT);
        else if (publishedAssemblies.status !== "present") setRead(publishedAssemblies);
    }

    useEffect(() => {
        if (!configured || publishedAssemblies.status !== "present") return;
        const publishedHashes = new Set(publishedAssemblies.value.map((a) => a.processDesignHash.toLowerCase()));
        return applyUntilCleanup(readNetwork(label, () => load(chainId, publishedHashes, { ownAct })), setRead);
        // `load` closes over `deps`, which the list names.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [chainId, publishedAssemblies, configured, label, ownAct, ...deps]);

    return read;
}
