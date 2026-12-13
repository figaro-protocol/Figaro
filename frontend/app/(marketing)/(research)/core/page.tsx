import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import type { ReactNode } from "react";
import Link from "@/components/shared/Link";
import { CtaLink } from "@/components/marketing/CtaLink";

export const metadata: Metadata = withOg({
    title: "The Core's contracts — Figaro",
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
        cta: "The contract catalog",
        href: "/docs/protocol/contracts/",
    },
    {
        line: "The agreement between strangers is secured cryptoeconomically: keeping its word is each party's best move while the others keep theirs.",
        body: (
            <>
                Cryptoeconomics is{" "}
                <Link href="/working-groups" className="text-ink-heading font-medium hover:underline">
                    the discipline that designs and characterizes the protocols governing the production, distribution and consumption of goods and services in a decentralized digital economy
                </Link>
                ; Figaro is one such protocol. Why the bond makes keeping the agreement each party&apos;s better move is on{" "}
                <Link href="/kernel" className="text-ink-heading font-medium hover:underline">
                    Mechanism
                </Link>
                , and the proof is in{" "}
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
        body: "The equilibrium is machine-checked in Lean 4, and further benches check the contracts. What each covers is on Security.",
        cta: "Security",
        href: "/security",
    },
];

export default function CoreDoor() {
    return (
        <>
            <MarketingHero
                title="Figaro Core: where a stranger's word is made good before the work"
                lead="What the four smart contracts of the Core are, and where each is specified. The Core holds the one closing that pays every seller at once and each party's bond, and ties each party's reports to the terms it signed; the terms stay with the parties, and the registries and the designer rewards stand beside the Core. Everything built above depends on these contracts, so they have no admin, no pause and no upgrade."
            >
                <div className="flex flex-wrap gap-4 mb-8">
                    <CtaLink href="/docs/protocol/contracts/" external>Read the spec</CtaLink>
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
                                <CtaLink href={s.href} external={s.href.startsWith("/docs/")}>{s.cta}</CtaLink>
                            </div>
                        </div>
                    ))}
                </div>

                <div className="mt-12 border-t border-default pt-8">
                    <h2 className="text-heading-h3 text-ink-heading mb-2">The contract catalog.</h2>
                    <p className="text-base text-ink-body leading-relaxed">
                        Every contract is a permissionless primitive, and no contract belongs to a dapp. Solidity 0.8.39. MIT, at{" "}
                        <a href="https://github.com/figaro-protocol/Figaro" target="_blank" rel="noopener noreferrer" className="text-ink-heading font-medium hover:underline">figaro-protocol/Figaro</a>
                        . Every contract with its ABI and install, the clause and agreement model, the per-chain deployment records, and every named revert an integrator can hit are in the{" "}
                        <a href="/docs/protocol/contracts/" className="text-ink-heading font-medium hover:underline">builder documentation</a>.
                    </p>
                </div>
            </section>
        </>
    );
}
