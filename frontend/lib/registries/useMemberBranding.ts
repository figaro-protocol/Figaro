/**
 * lib/registries/useMemberBranding.ts
 *
 * A member's branding (logo, cover image), read from the member's profile
 * through the one profile reader (`useCurrentMemberProfile`): a document that
 * reader refuses shows nothing here either.
 */
"use client";

import type { MemberBrandingMetadata } from "@figaro-protocol/sdk";
import { useCurrentMemberProfile } from "@/lib/registries/useMemberProfileDocument";
import { presentValue } from "@/lib/shared/networkRead";

export interface UseMemberBrandingResult {
    /** The branding the profile names, its locators as the member wrote them:
     *  the page resolves each through `resolveMemberDocumentUri`. */
    branding: MemberBrandingMetadata | null;
    isLoading: boolean;
}

export function useMemberBranding(
    memberAddress: `0x${string}` | undefined
): UseMemberBrandingResult {
    const profile = useCurrentMemberProfile(memberAddress);
    return {
        branding: presentValue(profile)?.branding ?? null,
        isLoading: memberAddress !== undefined && profile.status === "pending",
    };
}
