import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { OnboardingShell } from "@/components/members/OnboardingShell";
import { OnboardingProfileForm } from "@/components/members/OnboardingProfileForm";

const DESCRIPTION =
    "Your stable identity: name, description, location, branding, and the set of tokens you accept for resolution. Pinned to IPFS when you publish.";

export const metadata: Metadata = withOg({
    title: "Identity — Member onboarding",
    description: DESCRIPTION,
});

export default function OnboardingProfilePage() {
    return (
        <OnboardingShell
            stepId="profile"
            title="Your identity"
            description={
                <p>
                    {DESCRIPTION}
                </p>
            }
        >
            <OnboardingProfileForm />
        </OnboardingShell>
    );
}
