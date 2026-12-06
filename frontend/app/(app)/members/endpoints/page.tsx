import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { OnboardingShell } from "@/components/members/OnboardingShell";
import { OnboardingEndpointsForm } from "@/components/members/OnboardingEndpointsForm";

export const metadata: Metadata = withOg({
    title: "Endpoints — Member onboarding",
    description: "Optional. The IPFS node or pinning service your publications pin to, the RPC your reads go through. Stored in this browser only.",
});

export default function OnboardingEndpointsPage() {
    return (
        <OnboardingShell
            stepId="endpoints"
            title="Your endpoints"
            description={
                <p>
                    Optional. The IPFS node or pinning service your publications pin to, and the RPC your reads go through. Stored in this browser only. An empty chain RPC field uses the site&apos;s free public endpoint, a courtesy for a first look; if you need more, bring your own access. Publishing needs an IPFS node or a pinning service of your own, unless this site names a node.
                </p>
            }
        >
            <OnboardingEndpointsForm nextHref="/members/review" />
        </OnboardingShell>
    );
}
