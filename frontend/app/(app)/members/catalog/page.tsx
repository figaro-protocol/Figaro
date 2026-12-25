import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { OnboardingShell } from "@/components/members/OnboardingShell";
import { OnboardingCatalogForm } from "@/components/members/OnboardingCatalogForm";

const DESCRIPTION =
    "Your list of items. Each carries a name, price (in your default token), category, and an optional image. Pinned to IPFS separately from the profile so item edits don't re-pin your identity envelope.";

export const metadata: Metadata = withOg({
    title: "Catalog — Member onboarding",
    description: DESCRIPTION,
});

export default function OnboardingCatalogPage() {
    return (
        <OnboardingShell
            stepId="catalog"
            title="Your catalog"
            description={
                <p>
                    {DESCRIPTION}
                </p>
            }
        >
            <OnboardingCatalogForm />
        </OnboardingShell>
    );
}
