"use client";

import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";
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
