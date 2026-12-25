import type { OnboardingProfileDraft } from "@/lib/registries/onboardingState";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";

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
