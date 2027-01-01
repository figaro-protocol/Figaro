"use client";

import type { MemberProfileMetadata } from "@figaro-protocol/sdk";
import { useChainId } from "wagmi";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";
import { getMemberMetadataURI } from "@/lib/registries/membersRegistryIndexer";
import { fetchMemberProfile } from "@/lib/registries/profileFetcher";
import { readNetworkDocument, type NetworkRead } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";

/**
 * A member's profile document, read from the URI its registration names
 * through the one cached, size-capped profile reader (`fetchMemberProfile`).
 * Pending while it is read and while no URI is named; `failed` when no
 * gateway answered; `absent` when what answered is no profile.
 */
export function useMemberProfileDocument(metadataURI: string | null | undefined): NetworkRead<MemberProfileMetadata> {
    return useNetworkRead(
        metadataURI ? [metadataURI] : null,
        () => readNetworkDocument("memberProfileDocument", () => fetchMemberProfile(metadataURI as string)),
    );
}

/**
 * The profile `member` has registered now: its address from the members
 * registry's events, then the document. Pending while it is read and while no
 * wallet is named; `failed` when either read failed; `absent` when the wallet
 * is no member or its document is no profile. Display only: a disagreement
 * found after it was shown reads it again, and that read fails.
 */
export function useCurrentMemberProfile(member: `0x${string}` | undefined): NetworkRead<MemberProfileMetadata> {
    const chainId = useChainId();
    const disagreed = useHistoryDisagreements();
    return useNetworkRead(
        member ? [chainId, member] : null,
        () => readNetworkDocument("currentMemberProfile", async () => {
            const metadataURI = await getMemberMetadataURI(chainId, member as `0x${string}`);
            return metadataURI ? fetchMemberProfile(metadataURI) : null;
        }),
        disagreed,
    );
}
