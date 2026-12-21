import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { CtaLink } from "@/components/marketing/CtaLink";
import { RegistryCountLink } from "@/components/registries/RegistryCountLink";
import { DesignGraphCollapseFigure } from "@/components/figures/DesignGraphCollapseFigure";

export const metadata: Metadata = withOg({
    title: "Process designs — Figaro",
    description:
        "A process design composes registered agreements, each a reusable composition of clauses, into a process anyone can run. It is listed in the list of keys under the process design kind, keyed by its hash; the registry explorer reads the list's Registered events directly.",
});

export default function Assemblies() {
    return (
        <>
            <MarketingHero
                title="A process, designed once, run by anyone."
                lead={
                    <>
                        What a process design is, and which are registered.
                        A process design writes the terms for a whole process, once: who takes part, in
                        what order, and under which terms &mdash; a season of work, a freight
                        leg across an ocean, a data sale, a certified repair. Anyone who fits
                        it can run it without designing it again.
                    </>
                }
            >
                <p className="text-sm text-ink-muted leading-relaxed max-w-2xl mt-4">
                    This page explains process designs. The composing happens in the designer.
                </p>
                <CtaLink href="/processes/designer" className="mt-4" data-testid="cta-open-designer">
                    Open the designer
                </CtaLink>
            </MarketingHero>

            <MarketingSection title="In plain words.">
                <p className="text-sm text-ink-body leading-relaxed">
                    A process design is a ready-made shape for a process &mdash; who is involved and how the payment splits between them &mdash; that anyone can reuse without designing it from scratch.
                </p>
            </MarketingSection>

            <MarketingSection title="How one is composed.">
                <p className="text-sm text-ink-body leading-relaxed">
                    A process design is composed from registered agreements: each order in it holds one, a reusable composition of clauses registered once in the list of keys, under the agreement kind, and bound as is by any process design that needs it. A designer spawns sub-orders from any node and fills each with a registered agreement &mdash; or composes the clauses that define that edge into a new agreement, registered when the process design is published. The checkout writes which registered agreement and which process design an order instantiates into its agreement &mdash; one reserved leaf of the agreement&apos;s merkle tree that the chain can prove by inclusion. That leaf is where this site reads the process design an order runs on when it sends <Link href="#order-fee" className="underline">the order fee</Link>, a share of which goes to its designer.
                </p>
                <DesignGraphCollapseFigure
                    idPrefix="assemblies-design-collapse"
                    className="my-8"
                    designHeading="One registered process design"
                    designNodes={[
                        { label: "agreement-0 · shipper" },
                        { label: "agreement-1 · inspection", branch: true },
                        { label: "agreement-2 · freight forwarder" },
                        { label: "agreement-3 · ocean carrier" },
                        { label: "agreement-4 · customs agent" },
                        { label: "agreement-5 · drayage" },
                    ]}
                    branchNote="spawned from agreement-0, not the next link"
                    rootBuyerLabel="Importer of record"
                    commitOrder={[
                        "importer → shipper · G1",
                        "importer → inspection · G2",
                        "importer → forwarder · G3",
                        "importer → ocean carrier · G4",
                        "importer → customs agent · G5",
                        "importer → drayage · G6",
                    ]}
                    topologyNote={[
                        "G is the running total at a link, the sum the Core keeps,",
                        "and the only quantity it accumulates. Each seller bonds 2 × G at its own",
                        "commit, so G6 is the whole chain's value. The parent-child links ride in",
                        "the agreement as its topology leaf: merkle-bound at commit, never a field",
                        "the Core stores — which is why agreement-1 can hang off agreement-0 at design",
                        "time while agreement-2 carries the line onward.",
                    ]}
                    figureTitle="A composed process design, and the commit sequence it becomes"
                    figureDesc={
                        "On the left, a process design as composed: six orders, one of " +
                        "them hanging off the first rather than continuing the line. On the " +
                        "right, what the Core holds when that process design is run: six " +
                        "commits, every one of them to the same root buyer, extending a " +
                        "single accumulator that only rises. Resolution state records no " +
                        "parent, no child and no branch — the ordering survives only " +
                        "because the parties committed it in their agreement."
                    }
                    caption={
                        <>
                            The branch exists at design time and nowhere else. The Core
                            sees six commits extending one accumulator, each to the same
                            root buyer &mdash; which is why re-wiring the chain produces a
                            different process design, not a different Core.
                        </>
                    }
                />
            </MarketingSection>

            <MarketingSection title="Document-anchored, not catalog-listed.">
                <p className="text-sm text-ink-body leading-relaxed">
                    The whole on-chain record of a process design is four things under its kind and its hash: the wallet that registered it, when, whether its stake was withdrawn, and the address of its document. The registry stores no slug and no name: the readable slug in a URL is derived from the hash off-chain. The hash covers the composition &mdash; the registered agreements, their order and topology, and the terms composed once for the whole design &mdash; and not the name or the description, so renaming never forks it; exactly what each hash covers is in the <a href="/docs/protocol/clauses/" className="underline">manual</a>. Registration is permissionless and permanent once written, on the terms every registry here shares (<Link href="/registries#stake" className="underline">what that protects, and what the stake does</Link>). To change a process design, register the changed composition: it hashes differently, so it is a different process design, and the original designer of record&apos;s binding is untouched.
                </p>
            </MarketingSection>

            <MarketingSection title="Registered process designs." bottomPad="wide">
                <p className="text-sm text-ink-body leading-relaxed mb-6">
                    Every registered process design is searchable in the registry explorer &mdash; each
                    row one on-chain binding keyed by its process design hash, its document fetched
                    from IPFS, its designer of record the wallet that anchored it.
                </p>
                <RegistryCountLink family="assemblies" />
            </MarketingSection>

            <MarketingSection title="The order fee." sectionId="order-fee">
                <p className="text-sm text-ink-body leading-relaxed">
                    Drawing a shape once is work the whole network reuses, and this site pays for it with each order that runs on it. When the site sends an order to FigaroCore on the direct path, it sends a fee in the same transaction: a third of the gas of that order&apos;s commit and resolve, at the base fee. 60% goes to the designer of record of the order&apos;s process design, 30% to the DAO&apos;s Safe and 10% to the founder, and the order and the fee land together or not at all.
                </p>
                <p className="text-sm text-ink-body leading-relaxed mt-4">
                    The fee is the same for every order of its kind at the same base fee. An order with no registered process design, one whose designer withdrew its deposit, or one whose designer&apos;s address refuses ETH, sends that share to the DAO. Before the wallet opens, the site shows the fee, each recipient&apos;s address and where it read each one: the designer from the list of keys, the DAO from the deployment record, and the founder from the site&apos;s release. No contract charges the fee and the Core takes none. An order sent on the batch path carries none.
                </p>
            </MarketingSection>

        </>
    );
}
