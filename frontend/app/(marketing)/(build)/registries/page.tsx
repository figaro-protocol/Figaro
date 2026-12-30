import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "@/components/shared/Link";
import { withOg } from "@/lib/shared/pageMetadata";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { RegistryExplorer } from "@/components/registries/RegistryExplorer";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { RegistryLifecycleFigure } from "@/components/figures/RegistryLifecycleFigure";
import { PROSE_LINK } from "@/components/shared/proseLink";

// The registry explorer — the ONE reads-only search surface over the three
// protocol registries. The concept pages
// (/clauses, /processes, /members) keep the pitch plus a live count and a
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

            <MarketingSection title="The stake behind each registration." sectionId="stake">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Both registries &mdash; the list of keys (<code>KeyRegistry</code>), which holds clauses, agreements and process designs, each under its kind, and the members registry (<code>MembersRegistry</code>) &mdash; are anchored by the same anti-spam mechanism: a reclaimable stake in the native token &mdash; not the trade bond &mdash; priced to deter spam, not a party&apos;s deterrent against its own defection. Nothing can seize it; withdrawing de-surfaces the registration and reclaims the stake &mdash; each family&apos;s own way, below (readers hide what carries no live stake), so polluting a registry costs the stake &times; the time it stayed surfaced. The amount is set per deployment &mdash; read it with <code>registrationDeposit()</code> on the registry you are registering against, never from a remembered constant.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    What a withdrawal leaves behind differs by family. A clause&apos;s, an agreement&apos;s or a process design&apos;s binding is permanent &mdash; orders already committed against it must still resolve &mdash; so only the stake and the surfacing move, in two calls: the request ends the surfacing at once, and the stake is paid after a cooldown fixed at deployment &mdash; though the protocol surface refuses the request while processes composed from the work are still in flight; the smart contract cannot count that, so the SDK and this site are what enforce it. A participant registration is keyed to a wallet instead, and leaving clears it: a clause, an agreement or a process design is a permanent publication; a participant is a live identity.
                </p>
                <RegistryLifecycleFigure className="my-8" />
                <p className="text-base text-ink-body leading-relaxed">
                    The participant case is why there is a cooldown. De-listing is immediate, but the stake releases only after a delay fixed at deployment and published on-chain before anyone pays it &mdash; without the delay, a single stake could be walked through one identity after another. What a member&apos;s stake asks of a seller is on <Link href="/members" className={PROSE_LINK}>Join</Link>.
                </p>
            </MarketingSection>
        </>
    );
}
