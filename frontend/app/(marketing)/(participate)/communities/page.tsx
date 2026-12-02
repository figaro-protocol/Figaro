import type { Metadata } from "next";
import { Suspense } from "react";
import { withOg } from "@/lib/shared/pageMetadata";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { AssembliesShowcase } from "./_components/AssembliesShowcase";

// The users' side of the assemblies: served at /assemblies on the app host
// (the builders' host serves the registry page there). Everything below the
// hero is read from the registries as the page opens — see AssembliesShowcase.
export const metadata: Metadata = withOg({
    title: "Communities — Figaro",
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
                        Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. A community writes its own rules once and publishes them as a process: who does what, in what order, under which agreements. Anyone can use it, and nobody stands in the middle. Designers publish processes, sellers bind to them, and buyers select them. Every published process is below, read from the registry as this page opens.
                    </>
                }
            />
            <Suspense fallback={null}>
                <AssembliesShowcase />
            </Suspense>
        </>
    );
}
