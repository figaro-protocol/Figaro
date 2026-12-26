"use client";

/**
 * useMemberResolutionHistory — a member's public-graph resolution history, fetched
 * from the indexer. Recomputed from on-chain events on every load; nothing
 * is stored as a score. See DATA_LAYER.md § "Why the public side is public".
 */

import { useChainId } from "wagmi";
import { getBuyerOrSellerResolutionHistory, type MemberResolutionIndicators } from "@/lib/registries/memberResolutionHistory";
import { presentValue, readNetwork } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";

export interface UseSellerResolutionHistoryResult {
    resolutionHistory: MemberResolutionIndicators | null;
    isLoading: boolean;
}

export function useMemberResolutionHistory(seller: string | undefined): UseSellerResolutionHistoryResult {
    const chainId = useChainId();
    // Display: a disagreement found after the history was shown reads it
    // again, and that read fails.
    const disagreed = useHistoryDisagreements();
    // The history is shown only for the member it was read for: none while
    // another member's is read, and none when the read failed.
    const read = useNetworkRead(
        seller ? [chainId, seller] : null,
        () => readNetwork("useMemberResolutionHistory", () => getBuyerOrSellerResolutionHistory(chainId, seller as string)),
        disagreed,
    );
    return { resolutionHistory: presentValue(read), isLoading: !!seller && read.status === "pending" };
}
