import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { CtaLink } from "@/components/marketing/CtaLink";
import { MarketingSection } from "@/components/marketing/MarketingSection";

export const metadata: Metadata = withOg({
    title: "Research — Figaro",
    description:
        "The arguments, proofs and checks behind Figaro, read as a cryptoeconomic system: the papers by discipline and by industry, the mechanism, the nine invariants, security, and the data a trade leaves.",
});

// THE RESEARCH LANDING — the door of whoever examines the protocol before
// trusting it. Its shape is the Core landing's (`/core`): one declarative
// sentence per subject as its heading, one paragraph as its card, one button
// to the page that owns the how — the working groups, the mechanism, the
// invariants, security, the evidence, the index by industry. The papers are
// reached through Working Groups, the corpus's one doorway. A comprehension
// gap found by any tester is closed on the page a card points to, never by
// adding prose here.
const SUBJECTS: { line: string; body: string; cta: string; href: string }[] = [
    {
        line: "The papers are sorted into the eight disciplines of cryptoeconomics.",
        body: "Three come first whatever the reader's discipline: the whole system, the equilibrium, and what the verification of the contracts covers. After them, the group nearest the reader's own field.",
        cta: "Working Groups",
        href: "/working-groups",
    },
    {
        line: "Cooperation is the equilibrium on every order.",
        body: "Each party bonds before the trade, only the buyer resolves, and resolution pays every seller and refunds every bond at once. After performance the buyer strictly prefers resolving, and given that, performing is each seller's best response.",
        cta: "Mechanism",
        href: "/kernel",
    },
    {
        line: "Nine invariants state what FigaroCore enforces on every process.",
        body: "They are asymmetric bonding, cumulative bonding, buyer dominance, atomic resolution, no escape hatches, direct resolution, single-token binding, dual-signed commitment and content-addressed order ids. The page states each with what it means for a party to a trade, and links the code that enforces it.",
        cta: "Invariants",
        href: "/invariants",
    },
    {
        line: "What is proved and what is checked is stated bench by bench.",
        body: "The page sets out a verification stack of independent benches, each from a different angle: what each covers and what it cannot reach, and how the code is secured, bench by bench, with the bounty beside them.",
        cta: "Security",
        href: "/security",
    },
    {
        line: "Every trade leaves data for regulatory, legal, fiscal and market-making use first.",
        body: "On-chain, each trade's fingerprint is public: who moved what, to whom, in which token, and whether it resolved. The page shows which rows the chain enforced and which a member only declared, and how the parties keep their own detail sealed, disclose it or sell it.",
        cta: "Evidence",
        href: "/data",
    },
    {
        line: "A reader arriving from an industry starts at the papers that name it.",
        body: "The index runs from container shipping and air service to e-invoicing and tax, data markets and AI agents. Each entry opens the papers that treat it.",
        cta: "By industry",
        href: "/working-groups#index",
    },
];

export default function ResearchDoor() {
    return (
        <>
            <MarketingHero
                title="Research"
                lead={
                    <>
                        Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. The arguments, proofs and checks behind it are set out here to be examined before anything is trusted. Read through the field&apos;s own definitions, Figaro is a cryptoeconomic system, and{" "}
                        <Link href="/papers/figaro-as-a-cryptoeconomic-system" className="text-ink-heading font-medium hover:underline">
                            Figaro as a Cryptoeconomic System
                        </Link>
                        , the paper that makes that reading, is the first to read.
                    </>
                }
            />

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

            <MarketingSection title="What changes, layer by layer." sectionId="shifts" bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    In the project&apos;s reading, Figaro does not set one new mechanism in the old world. At each layer it replaces a habit a reader brings with another. Where a paper argues the change, it is named.
                </p>
                <div className="space-y-5 text-base text-ink-body leading-relaxed">
                    <p>
                        <strong className="text-ink-heading">What it is.</strong> A financial service holds a payment for others and releases it by a rule. Figaro is a protocol for coordinating work and goods that pass off the chain, and each bond is its own party&apos;s word.
                    </p>
                    <p>
                        <strong className="text-ink-heading">Enforcement.</strong> A court, a firm or a platform makes a broken promise good after the fact. On Figaro each party bears the cost of its own promise before the work.{" "}
                        <Link href="/papers/coordination-substrates" className="text-ink-heading font-medium hover:underline">
                            Coordination Substrates: Firm, Court, and Bond
                        </Link>
                    </p>
                    <p>
                        <strong className="text-ink-heading">Organization.</strong> A leader gives the work its direction and makes people collaborate. In a process, the signed terms give the direction, each seller stands behind the work before it, and nobody is paid until everybody is.{" "}
                        <Link href="/papers/asymmetric-bonding" className="text-ink-heading font-medium hover:underline">
                            Asymmetric Bonding and Buyer Dominance
                        </Link>
                    </p>
                    <p>
                        <strong className="text-ink-heading">Who holds the data.</strong> A platform keeps what a trade produces. On Figaro the party that produced it holds it, and the chain holds only a fingerprint.
                    </p>
                    <p>
                        <strong className="text-ink-heading">Who earns from the data.</strong> A platform sells it and pays the party nothing. On Figaro the party sells it on its own terms, and the buyer checks it against the fingerprint already on the chain.{" "}
                        <Link href="/papers/self-authenticating-data-sales" className="text-ink-heading font-medium hover:underline">
                            Self-Authenticating Data Sales
                        </Link>
                    </p>
                    <p>
                        <strong className="text-ink-heading">Books and filings.</strong> Books are kept by hand and sampled afterwards. On Figaro they are derived from the trade&apos;s own data when they are read, each line checkable against the chain.{" "}
                        <Link href="/papers/self-closing-ledger-periods" className="text-ink-heading font-medium hover:underline">
                            Bookkeeping as Protocol Byproduct
                        </Link>
                    </p>
                    <p>
                        <strong className="text-ink-heading">The token.</strong> An issuer, a bank or a state can freeze a means of payment. A process runs in any token its parties choose, a community&apos;s own among them, and is as free as that token&apos;s issuer leaves it.
                    </p>
                    <p>
                        <strong className="text-ink-heading">Growth.</strong> A platform subsidizes its users out of the rent it collects. Figaro collects no rent; it rewards designers by how much their process designs are used.
                    </p>
                    <p>
                        <strong className="text-ink-heading">Change.</strong> Someone can fix, pause or upgrade a service after release. Nobody can change Figaro&apos;s smart contracts; a change is a new deployment that parties move to one trade at a time.
                    </p>
                </div>
            </MarketingSection>
        </>
    );
}
