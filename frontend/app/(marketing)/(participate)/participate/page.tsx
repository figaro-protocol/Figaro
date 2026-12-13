import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { CtaLink } from "@/components/marketing/CtaLink";

export const metadata: Metadata = withOg({
    title: "Participate — Figaro",
    description:
        "Buy or sell goods, work or data with anyone, anywhere, yourself or through an agent: Figaro is decentralized and permissionless, so any wallet may trade.",
});

// THE PARTICIPATE LANDING — the door of buyers and sellers, a person's wallet
// or an agent's. Its shape is the Core landing's (`/core`): one declarative
// sentence per subject as its heading, one paragraph as its card, one button
// to the page that owns the how — buy, sell, through an agent. Then the bond in
// one sentence with its link, the link lines, and last the link to /trade, the
// next step of the reading path. The bond's amounts stand on no landing: they
// live on /agents/worked-example alone. Every other comprehension gap is closed on the page
// a card points to.
const SUBJECTS: { line: string; body: string; cta: string; href: string }[] = [
    {
        line: "You buy from a member's catalog with nothing but a wallet.",
        body: "The member directory shows who sells what, searchable by place and by name. You order from a seller's catalog, in a token the seller accepts.",
        cta: "Discover",
        href: "/discover",
    },
    {
        line: "You sell by publishing a profile buyers can find.",
        body: "Your profile carries a catalog of what you offer, the tokens you accept and the terms you trade under. A person, a business and an agent register the same way.",
        cta: "Join",
        href: "/members",
    },
    {
        line: "An agent can trade for you, with your wallet and your rules.",
        body: "You give the agent your rules, never your key: what to buy or sell, from whom, up to how much, in which token. A policy signer refuses every signature outside those rules.",
        cta: "Agents",
        href: "/agents",
    },
];

const LINK_CLASS = "text-ink-heading font-medium hover:underline";

export default function ParticipateDoor() {
    return (
        <>
            <MarketingHero
                title="Participate"
                lead="Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. Three things do the work someone in the middle does today, and none does it alone: the terms each party signs before the work, one closing that pays every seller at once, and a bond each party locks. Any wallet may take part, a person's, a business's, a machine's or an agent's: find a seller, or let buyers find you."
            />

            <section className="container mx-auto px-6 pb-12 max-w-3xl">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-10 gap-y-10 border-t border-default pt-10">
                    {SUBJECTS.map((s) => (
                        <div key={s.href} className="flex flex-col">
                            <h2 className="text-heading-h3 text-ink-heading mb-2">{s.line}</h2>
                            <p className="text-base text-ink-body leading-relaxed grow">{s.body}</p>
                            <div className="mt-4">
                                <CtaLink href={s.href}>{s.cta}</CtaLink>
                            </div>
                        </div>
                    ))}
                </div>
            </section>

            <section className="container mx-auto px-6 pb-20 max-w-3xl">
                <p className="border-t border-default pt-10 mb-8 text-base text-ink-body leading-relaxed">
                    Each side locks a bond before the work and gets it back when the buyer closes; the cost is gas, the chain&apos;s charge for each transaction.{" "}
                    <Link href="/agents/worked-example" className={LINK_CLASS}>
                        What each party locks and gets back, amount by amount
                    </Link>
                    .
                </p>

                <div className="border-t border-default pt-8 space-y-2">
                    <p className="text-sm text-ink-muted leading-relaxed">
                        <Link href="/faq#before-you-send" className={LINK_CLASS}>
                            Before your first trade: what it costs, and what happens if something goes wrong
                        </Link>
                    </p>
                    <p className="text-sm text-ink-muted leading-relaxed">
                        <Link href="/communities" className={LINK_CLASS}>
                            Communities: what you can trade, and who offers each kind
                        </Link>
                    </p>
                    <p className="text-base text-ink-body leading-relaxed pt-6">
                        <Link href="/trade" className={LINK_CLASS}>
                            How a buyer and several sellers find each other and agree a price
                        </Link>
                    </p>
                </div>
            </section>
        </>
    );
}
