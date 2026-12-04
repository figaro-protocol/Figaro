import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { OnboardingShell } from "@/components/members/OnboardingShell";
import { OnboardingAssembliesForm } from "@/components/members/OnboardingAssembliesForm";

export const metadata: Metadata = withOg({
    title: "Sell through — Member onboarding",
    description: "Pick the process designs registered on this network that you bind to. Per-process-design customization is added after first registration.",
});

export default function OnboardingAssembliesPage() {
    return (
        <OnboardingShell
            stepId="assemblies"
            title="Process designs you sell through"
            description={
                <p>
                    Pick the process designs registered on this network that you bind to. Per-process-design customization (trusted co-sellers, mechanism configuration) is added after first registration.
                </p>
            }
        >
            <OnboardingAssembliesForm />
        </OnboardingShell>
    );
}
