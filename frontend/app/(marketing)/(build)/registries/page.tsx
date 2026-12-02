import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "@/components/shared/Link";
import { withOg } from "@/lib/shared/pageMetadata";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { RegistryExplorer } from "@/components/registries/RegistryExplorer";

// The registry explorer — the ONE reads-only search surface over the three
// protocol registries. The concept pages
// (/clauses, /assemblies, /members) keep the pitch plus a live count and a
// link here; this page carries the inventories, searchable and faceted.
// The nav label derives from this title ("Registries"); the h1 is the
// page name ("Registry explorer").
export const metadata: Metadata = withOg({
    title: "Registries — Figaro",
    description:
        "Search what is registered on the network: every clause, agreement, process design and member, read live from the two registries' event streams and IPFS — faceted by article, registeredBy, composed clause, and live stake. Nothing bundled, nothing ranked.",
});

export default function Registries() {
    return (
        <>
            <MarketingHero
                title="Registry explorer."
                lead={
                    <>
                        Figaro is a decentralized, permissionless protocol on which people,
                        businesses, machines and software agents who do not know each other
                        organize work and trade among themselves, with no one above them.
                        Designers publish the terms trades run on, and members publish their
                        profiles, in two on-chain registries: the list of keys and the members
                        registry. Each lists and never admits, and nobody asks permission to
                        appear. This explorer reads every clause, agreement, process design and
                        member registered on the network this site reads &mdash; each row an on-chain registration with a live stake, its
                        content fetched from IPFS. Search, facet, sort; nothing here is a
                        bundled roster, and nothing is ranked by use. This lists every
                        registration, including wallets offering nothing; ordering happens on{" "}
                        <Link href="/discover" className="underline">Discover</Link>.
                    </>
                }
            />
            <section className="container mx-auto px-6 pb-24 max-w-3xl">
                <Suspense fallback={<p className="text-sm text-ink-muted">Reading the registry&hellip;</p>}>
                    <RegistryExplorer />
                </Suspense>
            </section>
        </>
    );
}
