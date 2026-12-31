import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { EndpointsNote } from "@/components/members/EndpointsNote";
import { OnboardingShell } from "@/components/members/OnboardingShell";
import { OnboardingEndpointsForm } from "@/components/members/OnboardingEndpointsForm";

const DESCRIPTION =
    "Optional. The IPFS node or pinning service your publications pin to, and the RPC your reads go through. Stored in this browser only.";

export const metadata: Metadata = withOg({
    title: "Endpoints — Member onboarding",
    description: DESCRIPTION,
});

export default function OnboardingEndpointsPage() {
    return (
        <OnboardingShell
            stepId="endpoints"
            title="Your endpoints"
            description={
                <p>
                    {DESCRIPTION} <EndpointsNote />
                </p>
            }
        >
            <OnboardingEndpointsForm nextHref="/members/review" />
        </OnboardingShell>
    );
}
