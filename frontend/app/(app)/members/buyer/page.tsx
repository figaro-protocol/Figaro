import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { OnboardingShell } from "@/components/members/OnboardingShell";
import { OnboardingBuyerForm } from "@/components/members/OnboardingBuyerForm";

const DESCRIPTION =
    "Subscribe the process designs you buy through and choose which of the data those trades co-produce you offer for sale — your side of every purchase is yours to sell, on your terms.";

export const metadata: Metadata = withOg({
    title: "Buy through — Member onboarding",
    description: DESCRIPTION,
});

export default function OnboardingBuyerPage() {
    return (
        <OnboardingShell
            stepId="buyer"
            title="Process designs you buy through"
            description={
                <p>
                    {DESCRIPTION}
                </p>
            }
        >
            <OnboardingBuyerForm />
        </OnboardingShell>
    );
}
