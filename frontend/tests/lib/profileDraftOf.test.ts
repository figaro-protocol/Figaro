/**
 * profileDraftOf: the one mapping from a published profile to the draft an
 * edit form starts from. Every field the draft carries comes across, the tax
 * number and the profile-filled clause values included, and nothing else.
 */
import { describe, expect, it } from "vitest";
import { profileDraftOf } from "@/lib/registries/onboardingState";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";

describe("profileDraftOf", () => {
    it("carries every draft field of the profile, and none of the others", () => {
        const draft = {
            name: "A member",
            description: "What it sells",
            specialty: "Coffee",
            taxNumber: "PT123456789",
            location: { geohash: "eyckr", addressText: "Lisbon" },
            branding: { logo: "ipfs://logo" },
            assets: { heroImage: "ipfs://hero" },
            acceptedTokens: [{ address: "0x00000000000000000000000000000000000000c1", symbol: "TOK" }],
            defaultTokenAddress: "0x00000000000000000000000000000000000000c1",
            profileClauseValues: { dimweight: { divisor: 5000 } },
        };
        const profile = {
            ...draft,
            subjectAddress: "0x00000000000000000000000000000000000000a1",
            catalogURI: "ipfs://catalog",
            processDesignBindings: [],
        } as unknown as MemberProfileMetadata;
        expect(profileDraftOf(profile)).toEqual(draft);
    });
});
