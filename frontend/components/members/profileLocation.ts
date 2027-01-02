import type { OnboardingProfileDraft } from "@/lib/registries/onboardingState";
import type { MemberProfileMetadata } from "@figaro-protocol/sdk";

/**
 * A draft's location as the published profile carries it. The draft marks
 * `geohash` optional and the profile requires a string, so an absent geohash
 * is `""`. A location that states neither a geohash nor an address says
 * nothing and is absent. The one mapping, for the review's publish and the
 * edit page's save; the inverse of `profileDraftOf`'s pass-through.
 */
export function profileLocationOf(location: OnboardingProfileDraft["location"]): MemberProfileMetadata["location"] {
    if (!location?.geohash && !location?.addressText) return undefined;
    return { geohash: location.geohash ?? "", addressText: location.addressText };
}

/** The published profile's fields a draft states, each as the profile carries
 *  it: the inverse of `profileDraftOf`, for the review's publish and the edit
 *  page's save. */
export function profileFieldsOf(draft: OnboardingProfileDraft) {
    return { ...draft, location: profileLocationOf(draft.location) };
}
