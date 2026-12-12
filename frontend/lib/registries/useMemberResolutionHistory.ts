"use client";

/**
 * useMemberResolutionHistory — a member's public-graph resolution history, fetched
 * from the indexer. Recomputed from on-chain events on every load; nothing
 * is stored as a score. See DATA_LAYER.md § "Why the public side is public".
 */

import { useEffect, useState } from "react";
import { useChainId } from "wagmi";
import { getSellerResolutionHistory, type MemberResolutionIndicators } from "@/lib/registries/memberResolutionHistory";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";

export interface UseSellerResolutionHistoryResult {
    resolutionHistory: MemberResolutionIndicators | null;
    isLoading: boolean;
}

export function useMemberResolutionHistory(seller: string | undefined): UseSellerResolutionHistoryResult {
    const chainId = useChainId();
    const [resolutionHistory, setResolutionHistory] = useState<MemberResolutionIndicators | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    // Display: a disagreement found after the history was shown reads it
    // again, and that read fails.
    const disagreed = useHistoryDisagreements();

    // The synchronous resets run during render, on the render the inputs
    // change (`useDepsChanged`); the effect fetches only.
    const inputsChanged = useDepsChanged([chainId, seller]);
    if (inputsChanged) {
        if (!seller) setResolutionHistory(null);
        else setIsLoading(true);
    }

    useEffect(() => {
        if (!seller) return;
        let canceled = false;
        getSellerResolutionHistory(chainId, seller)
            .then((record) => {
                if (canceled) return;
                setResolutionHistory(record);
                setIsLoading(false);
            })
            .catch(() => {
                if (canceled) return;
                setResolutionHistory(null);
                setIsLoading(false);
            });
        return () => { canceled = true; };
    }, [chainId, seller, disagreed]);

    return { resolutionHistory, isLoading };
}
