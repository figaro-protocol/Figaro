import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "@/components/shared/Link";
import { withOg } from "@/lib/shared/pageMetadata";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { AssembliesShowcase } from "./_components/AssembliesShowcase";

// The users' side of the assemblies: served at /processes on the app host
// (the builders' host serves the registry page there). Everything below the
// hero is read from the registries as the page opens — see AssembliesShowcase.
export const metadata: Metadata = withOg({
    title: "What you can trade — Figaro",
    description:
        "What you can trade on Figaro: every process a designer has published, what each is for, who offers it, and the questions its designer answers — read from the registry as the page opens.",
});

export default function AssembliesForUsers() {
    return (
        <>
            <MarketingHero
                title="What you can trade."
                lead={
                    <>
                        Which processes you can trade through, and who offers each. A process is a community&apos;s rules, published once: who does what, in what order, under which agreements. Designers publish processes, sellers bind to them, and buyers select them. Every published process is below, read from the registry as this page opens.
                    </>
                }
            />
            <Suspense fallback={null}>
                <AssembliesShowcase />
            </Suspense>
            <div className="container mx-auto px-6 pb-12">
                <p className="text-sm text-ink-muted" data-testid="communities-agreements-link">
                    Each process above links to its agreements, written out as terms that anyone reads with no wallet. The page that shows them is{" "}
                    <Link href="/communities/agreements" className="text-ink-heading underline hover:text-ink-body">the agreements of a process</Link>.
                </p>
            </div>
        </>
    );
}
