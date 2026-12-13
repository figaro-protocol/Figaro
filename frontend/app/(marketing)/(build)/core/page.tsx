import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import type { ReactNode } from "react";
import Link from "@/components/shared/Link";
import { CtaLink } from "@/components/marketing/CtaLink";

export const metadata: Metadata = withOg({
    title: "Code — Figaro",
    description:
        "Four smart contracts, decentralized and permissionless. The agreement between strangers is secured cryptoeconomically: keeping its word is each party's best move while the others keep theirs. The contracts are proven and checked.",
});

// THE CORE LANDING — three subjects and nothing else: the four contracts,
// cryptoeconomics, and security. Its shape is the home page's: the tagline,
// the one button, the three subjects as bullets, then the same three as cards,
// each its paragraph and the one button that opens its page. No process
// walk-through, no gas, no bond arithmetic, no roles: those are how, and they
// live on the pages the cards open. A comprehension gap found by any tester is
// closed on the page a card points to, never by adding prose here. The
// outside-audit caveat is a footnote at the foot of the page, never a headline.
const SUBJECTS: { line: string; body: ReactNode; cta: string; href: string }[] = [
    {
        line: "Four smart contracts, decentralized and permissionless.",
        body: "FigaroCore holds each bond on the direct path and resolves a process. CommitmentTypes defines the commitment each party signs. AttestationCoordinator binds what a party attests to the agreement it signed. FigaroBatchVerifier accepts a validity proof of many processes in one transaction.",
        cta: "The spec",
        href: "/spec",
    },
    {
        line: "The agreement between strangers is secured cryptoeconomically: keeping its word is each party's best move while the others keep theirs.",
        body: (
            <>
                Cryptoeconomics is{" "}
                <Link href="/working-groups" className="text-ink-heading font-medium hover:underline">
                    the discipline that designs and characterizes the protocols governing the production, distribution and consumption of goods and services in a decentralized digital economy
                </Link>
                ; Figaro is one such protocol. Each party bonds before the trade, and the bond makes keeping the agreement that party&apos;s better move, which the others can count on. Only the buyer resolves, and resolution pays every seller and refunds every bond at once. The proof that cooperation is the equilibrium is in{" "}
                <Link href="/papers/asymmetric-bonding" className="text-ink-heading font-medium hover:underline">
                    Asymmetric Bonding and Buyer Dominance
                </Link>
                .
            </>
        ),
        cta: "The nine invariants",
        href: "/invariants",
    },
    {
        line: "The contracts are proven and checked.",
        body: "The equilibrium is machine-checked in Lean 4. The contracts are checked by Foundry, Halmos, Certora, TLA+, Echidna, and static analysis.",
        cta: "Security",
        href: "/security",
    },
];

export default function CoreDoor() {
    return (
        <>
            <MarketingHero
                title="Figaro Core: where a stranger's word is made good before the work"
                lead="Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. Three things do the work someone in the middle does today: the terms each party signs, one closing that pays every seller at once, and a bond each party locks. The Core is four smart contracts that hold the last two and tie each party's reports to the terms it signed; the terms stay with the parties, and the registries and the designer rewards stand beside the Core. Everything built above depends on these contracts, so they have no admin, no pause and no upgrade."
            >
                <div className="flex flex-wrap gap-4 mb-8">
                    <CtaLink href="/spec">Read the spec</CtaLink>
                </div>
                <ul className="text-body-lead text-ink-muted max-w-2xl list-disc pl-6 space-y-2">
                    {SUBJECTS.map((s) => (
                        <li key={s.href}>{s.line}</li>
                    ))}
                </ul>
            </MarketingHero>

            <section className="container mx-auto px-6 pb-20 max-w-3xl">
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
        </>
    );
}
