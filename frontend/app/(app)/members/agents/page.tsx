import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { OnboardingShell } from "@/components/members/OnboardingShell";
import { OnboardingAgentsForm } from "@/components/members/OnboardingAgentsForm";

const DESCRIPTION =
    "Optional. ERC-8004-compatible service endpoints — where other members route offers and calls to this wallet. Endpoints declare reachability, not what runs the wallet: skip them and the wallet is simply unreachable for inbound coordination; nothing else changes.";

export const metadata: Metadata = withOg({
    title: "Agent endpoints — Member onboarding",
    description: DESCRIPTION,
});

export default function OnboardingAgentsPage() {
    return (
        <OnboardingShell
            stepId="agents"
            title="Agent endpoints"
            description={
                <p>
                    {DESCRIPTION}
                </p>
            }
        >
            <OnboardingAgentsForm />
        </OnboardingShell>
    );
}
