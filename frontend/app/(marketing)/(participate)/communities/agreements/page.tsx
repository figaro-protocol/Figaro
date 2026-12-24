import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { DesignAgreements } from "@/components/assemblies/DesignAgreements";
import { Breadcrumb } from "@/components/shared/Breadcrumb";
import { MarketingHero } from "@/components/marketing/MarketingHero";

export const metadata: Metadata = withOg({
    title: "The agreements of a process — Figaro",
    description:
        "What closing asks of the buyer, what follows if the buyer never closes, and one registered process's agreements read as terms: each clause, who fills each field, the designer's values, which fields are private, and what each party attests while the process is open. Read from the network as the page opens.",
});

/**
 * /communities/agreements?slug=<slug> — one registered process design's
 * agreements as terms a person reads, with no wallet. The slug is an
 * open-world id, so it rides in a query parameter read client-side
 * (`DesignAgreements` through `QueryParamPage`'s boundary); the page
 * prerenders to a static shell. Its top heading stands here, outside that
 * boundary, so the prerendered page carries it whatever the address names:
 * `/communities` links here with no design named.
 */
export default function Page() {
    return (
        <>
            <div className="container mx-auto px-6 pt-8">
                <Breadcrumb
                    items={[
                        { label: "Participate", href: "/participate" },
                        { label: "What you can trade", href: "/communities" },
                        { label: "The agreements of a process" },
                    ]}
                />
            </div>
            <MarketingHero title="The agreements of a process." />
            <DesignAgreements />
        </>
    );
}
