import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { RewardsView } from "./_components/RewardsView";

export const metadata: Metadata = withOg({
    title: "Claim rewards — Figaro",
    description:
        "The designer-rewards distribution: usage is counted on chain as it happens, a period's counts go final when it ends, and the designer of each process design claims its share of that period's allocation.",
});

export default function RewardsPage() {
    return <RewardsView />;
}
