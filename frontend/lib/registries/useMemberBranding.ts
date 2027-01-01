/**
 * lib/registries/useMemberBranding.ts
 *
 * A member's branding (logo, cover image), read from the member's profile
 * through the one profile reader (`fetchMemberProfile`): a document that
 * reader refuses shows nothing here either.
 */
"use client";

import type { MemberBrandingMetadata } from "@figaro-protocol/sdk";
import { fetchMemberProfile } from "@/lib/registries/profileFetcher";
import { useAsyncMemberResource } from "@/lib/registries/useAsyncMemberResource";

export interface UseMemberBrandingResult {
    /** The branding the profile names, its locators as the member wrote them:
     *  the page resolves each through `resolveMemberDocumentUri`. */
    branding: MemberBrandingMetadata | null;
    isLoading: boolean;
    error: string | null;
}

async function fetchBranding(metadataURI: string): Promise<MemberBrandingMetadata | null> {
    return (await fetchMemberProfile(metadataURI))?.branding ?? null;
}

export function useMemberBranding(
    memberAddress: `0x${string}` | undefined
): UseMemberBrandingResult {
    const { data, isLoading, error } = useAsyncMemberResource(memberAddress, {
        fetcher: fetchBranding,
        failureMessage: "Failed to fetch branding",
    });
    return { branding: data, isLoading, error };
}
