import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { CtaLink } from "@/components/marketing/CtaLink";

export const metadata: Metadata = withOg({
    title: "Build — Figaro",
    description:
        "Figaro is a protocol on which strangers organize work and trade with no one above them. Publish clauses, agreements and process designs for anyone to compose, and be rewarded for the use real trades make of your process designs; the Core is deployed once, decentralized and permissionless, and anyone builds above it.",
});

// THE BUILD LANDING — the door of whoever writes and publishes what trades are
// made on. Its shape is the Core landing's (`/core`): one ranked first action in
// the hero, then one declarative sentence per subject as its heading, one
// paragraph as its card, one button to the page that owns the how — clauses,
// assemblies, the code, agents, designer rewards — then one line on what is
// proved and checked. The first action is the run tutorial in the builder
// documentation, and the second, one muted line below it, the design tutorial;
// the builder documentation is the docs-site, a separate build under `/docs` on
// the same host (`trailingSlash: true`), so both are plain anchors, and its root
// is reached from the header's Build menu. The action names WHAT the tutorial
// does; its steps live on the tutorial. A comprehension
// gap found by any tester is closed on the page a card points to, never by
// adding prose here.
const SUBJECTS: { line: string; body: string; cta: string; href: string }[] = [
    {
        line: "A clause is one term of an agreement, written once for anyone to compose.",
        body: "A clause defines one relationship, between a buyer and a seller or between two sellers, such as carriage, applicable law or the terms on which data is licensed. Its spec is public and its hash is registered on-chain.",
        cta: "Clauses",
        href: "/clauses",
    },
    {
        line: "A process design composes agreements into a process anyone can run.",
        body: "It states who takes part, in what order and under which terms, and it composes with the chain's other contracts, such as a swap or a payment splitter. Sellers bind the process designs they trade under, and buyers choose among them.",
        cta: "Process designs",
        href: "/assemblies",
    },
    {
        line: "Four smart contracts, decentralized and permissionless, form the Core.",
        body: "A process built on them makes a stranger's promise good before the trade, where the firm, the platform and the court of first resort make it good after. It displaces them, but does not completely substitute them.",
        cta: "Code",
        href: "/core",
    },
    {
        line: "An agent builds and trades on the same footing as a person.",
        body: "Software holding a key buys, sells, designs clauses, agreements and process designs, and operates a wallet under its holder's policy. Four open prompts and a policy signer are published for it.",
        cta: "Agents",
        href: "/agents",
    },
    {
        line: "A designer is rewarded for the use real trades make of its process designs.",
        body: "Each seller of a resolved process is one count of the one process design its first order names. Each half-year with a counted use releases a thirty-second of a fixed reserve of florins, shared among process designs by their counts; a clause and an agreement earn nothing from it. No vote allocates the reward.",
        cta: "Designer Rewards",
        href: "/rpgf",
    },
];

export default function BuildDoor() {
    return (
        <>
            <MarketingHero
                title="Build"
                lead="Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. Three things do the work someone in the middle does today, and none does it alone: the terms each party signs before the work, one closing that pays every seller at once, and a bond each party locks. A builder writes the first: you publish clauses, reusable terms of an agreement, and process designs that compose them, for anyone to use without asking, and you are rewarded for the use real trades make of your process designs. The Core holds the closing and the bonds; it is deployed once, with no admin, and anyone builds above it."
            >
                <div className="mt-8 max-w-2xl">
                    <p className="text-body-lead text-ink-heading font-medium mb-6">
                        Start by running a published process design end to end on your own machine.
                    </p>
                    <div className="flex flex-wrap gap-4 mb-4">
                        <CtaLink href="/docs/building/run-a-published-composition/" external>
                            Run a published composition
                        </CtaLink>
                    </div>
                    <p className="text-sm text-ink-muted leading-relaxed">
                        <a href="/docs/building/design-a-composition/" className="text-ink-heading font-medium hover:underline">
                            Then: Design a composition
                        </a>
                    </p>
                </div>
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

                <div className="mt-12 border-t border-default pt-8">
                    <p className="text-sm text-ink-muted leading-relaxed max-w-2xl">
                        The equilibrium is proved, and its best-response inequalities are checked again in a proof assistant, separately from the code; six further benches check the contracts. What each covers:{" "}
                        <Link href="/security" className="text-ink-heading font-medium hover:underline">
                            Security
                        </Link>
                        .
                    </p>
                </div>
            </section>
        </>
    );
}
