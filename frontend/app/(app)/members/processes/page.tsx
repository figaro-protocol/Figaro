import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { OnboardingShell } from "@/components/members/OnboardingShell";
import { OnboardingProcessDesignsForm } from "@/components/members/OnboardingProcessDesignsForm";

const DESCRIPTION =
    "Pick the process designs registered on this network that you bind to. Per-process-design customization (trusted co-sellers, mechanism configuration) is added after first registration.";

export const metadata: Metadata = withOg({
    title: "Sell through — Member onboarding",
    description: DESCRIPTION,
});

export default function OnboardingProcessDesignsPage() {
    return (
        <OnboardingShell
            stepId="process-designs"
            title="Process designs you sell through"
            description={
                <p>
                    {DESCRIPTION}
                </p>
            }
        >
            <OnboardingProcessDesignsForm />
        </OnboardingShell>
    );
}
