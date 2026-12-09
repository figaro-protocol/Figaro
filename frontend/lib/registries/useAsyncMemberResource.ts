/**
 * lib/registries/useAsyncMemberResource.ts
 *
 * Generic shape for "member address → resolved metadataURI → fetched
 * resource" hooks (e.g. useMemberBranding → resolved branding). Each caller
 * wraps this with a typed result alias and a fixed fetcher.
 */
"use client";

import { useState, useEffect, useCallback } from "react";
import { useChainId } from "wagmi";
import { getMemberMetadataURI } from "@/lib/registries/membersRegistryIndexer";
import { extractErrorMessage } from "@/lib/shared/errors";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";

export interface UseAsyncMemberResourceResult<T> {
    data: T | null;
    isLoading: boolean;
    error: string | null;
    /** Force re-fetch (bump the internal fetchKey). */
    refetch: () => void;
}

export interface UseAsyncMemberResourceOptions<T> {
    /** Fetch a `T` from the resolved member-metadata URI. The same function
     *  on every render (module scope, or memoized): it keys the reset made
     *  during render, and a new function each render re-renders without end. */
    fetcher: (metadataURI: string) => Promise<T>;
    /** Fallback toast/error string when the fetcher throws. */
    failureMessage: string;
    /** Extra deps (e.g. a service handle) that should re-trigger the fetch;
     *  each stable across renders, as `fetcher` is. */
    extraDeps?: ReadonlyArray<unknown>;
}

export function useAsyncMemberResource<T>(
    address: `0x${string}` | undefined,
    options: UseAsyncMemberResourceOptions<T>,
): UseAsyncMemberResourceResult<T> {
    const { fetcher, failureMessage, extraDeps } = options;
    const chainId = useChainId();
    const [data, setData] = useState<T | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [fetchKey, setFetchKey] = useState(0);
    // Display: a disagreement found after the resource was shown reads it
    // again, and that read fails.
    const disagreed = useHistoryDisagreements();

    // The synchronous resets run during render, on the render an input
    // changes (`useDepsChanged`); the effect fetches only.
    const inputsChanged = useDepsChanged([chainId, address, fetchKey, fetcher, failureMessage, ...(extraDeps ?? [])]);
    if (inputsChanged) {
        if (!address) {
            setData(null);
            setIsLoading(false);
        } else {
            setIsLoading(true);
        }
        setError(null);
    }

    useEffect(() => {
        if (!address) return;
        let canceled = false;

        getMemberMetadataURI(chainId, address)
            .then(async (metadataURI) => {
                if (canceled) return;
                if (!metadataURI) {
                    setData(null);
                    setIsLoading(false);
                    return;
                }
                const result = await fetcher(metadataURI);
                if (!canceled) {
                    setData(result);
                    setIsLoading(false);
                }
            })
            .catch((err) => {
                if (canceled) return;
                setError(extractErrorMessage(err, failureMessage));
                setIsLoading(false);
            });

        return () => { canceled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [chainId, address, fetchKey, fetcher, failureMessage, disagreed, ...(extraDeps ?? [])]);

    const refetch = useCallback(() => {
        setFetchKey((k) => k + 1);
    }, []);

    return { data, isLoading, error, refetch };
}
