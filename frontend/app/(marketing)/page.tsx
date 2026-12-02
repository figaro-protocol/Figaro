import type { Metadata } from "next";
import type { ReactNode } from "react";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { CtaLink } from "@/components/marketing/CtaLink";
import { WholeStripFrame } from "@/components/figures/WholeStripFigure";

export const metadata: Metadata = withOg({
    title: "Figaro",
    description:
        "Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. Signed terms, one closing that pays every seller at once, and a bond each side locks before the work together make keeping your word the better move. The cost is gas.",
});

// THE HOME PAGE, told top-down, with the three doors after each stage so a reader can leave
// or read on. The first screen is what sticks: what Figaro is in one sentence; what changes
// for the reader, told as causes (today you join something someone else runs, and why;
// Figaro removes the reason for the middle); the three things at the root, as equals and
// none alone (the terms, the one closing, the bond last); what each side locks, with one
// figure and the buyer who never closes; the builder's paragraph and the proof sentence;
// then the doors. Readers repeat whatever stands at the root, so no one mechanism stands
// there alone, and the top is told in sentences, never as a table. Next, the
// problem whole (power, trust and the protests, the line from left to right and the
// alternative people disagree on, the infrastructures people depend on, the platforms and
// the AI build-out, with "the way we read it" marking the reading) and a fix (the lineage
// from Bitcoin and Ethereum, what Figaro secures, no one in the middle, where buyers and
// sellers find each other); then the doors again. Then what changes for the reader as six
// frames (`WholeStripFigure`), the fifth data's two halves, privacy and income, the sixth how
// the network grows, designers rewarded by use bringing their own communities; one section
// for what a process composes with (other protocols, and legal and regulatory norms); one for
// why it is safe (the proof, the bond with every assumption stated in order and the worked
// example's numbers, the stall, the benches and the bounty's terms, this website as one
// interface, who is behind it); and the doors a third time, with "My word is my bond." as the
// page's last words. The problem is told as what the reader lives through, never as
// declarations about the world. One DOORS list renders all three times; the Build door's
// line is the invitation's. The category word stands in the body only, never in the
// headline, the lead or the metadata. Platforms are named by function; no named trade and no
// named industry, because the activity the protocol carries is unbounded.

const DOORS: { label: string; line: string; href: string }[] = [
    {
        label: "Build",
        line: "Build on the substrate we developed for you. Use it to secure whatever economic system you want: define the processes, the data rules and, if you choose, the token they run in.",
        href: "/terms",
    },
    {
        label: "Participate",
        line: "Use the processes: buy from a member, or publish what you sell so buyers can find you.",
        href: "/participate",
    },
    {
        label: "Research",
        line: "Contribute in your own local working groups, without asking anyone’s permission. The papers are there to start the discussion and place Figaro in its lineage; the proofs and the data a trade leaves are there to check.",
        href: "/research",
    },
];

// The three doors, rendered after the hero, after "A fix" and at the page's end: one list,
// one render, a distinct test id at each place.
function Doors({ testId, className }: { testId: string; className: string }) {
    return (
        <div className={`${className} grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-8`} data-testid={testId}>
            {DOORS.map((d) => (
                <div key={d.href} className="flex flex-col">
                    <p className="text-base text-ink-body leading-relaxed grow mb-4">{d.line}</p>
                    <div>
                        <CtaLink href={d.href}>{d.label}</CtaLink>
                    </div>
                </div>
            ))}
        </div>
    );
}

const FRAMES: { line: string; fact: string }[] = [
    {
        line: "You trade with anyone, anywhere, in any token, and nobody stands between you: no intermediary, no boss, no administrator with a key.",
        fact: "A person, a business, a machine or a software agent takes part through its own wallet. A community can have its own token: the tokens your wallet holds show which communities you belong to, and you choose them.",
    },
    {
        line: "Anyone writes the terms trades run on, and no firm and no shareholders stand behind them; a market, a cooperative and a mutual-aid group run on the same contracts.",
        fact: "A term, such as how goods are carried, which law applies or how data may be used, is written once and registered on-chain, and anyone can reuse it. Terms compose into whole processes, each with the economics its designer chose: a market, a cooperative and a mutual-aid group run on the same smart contracts.",
    },
    {
        line: "The costs of collaborating, cooperating, coordinating and communicating are gone; what is left is gas, pennies on the busiest network and fractions of a penny or nothing on others.",
        fact: "Before a seller's work begins, the buyer and that seller sign the terms of their order, the payment included.",
    },
    {
        line: "You keep what you earn. Nobody takes a cut, and no shareholder holds a claim on what you make.",
        fact: "Nobody takes a cut. When the buyer closes the trade, each seller receives its whole payment in that one transaction, and every bond is refunded.",
    },
    {
        line: "Your data is private, and it is yours to sell.",
        fact: "Privacy: which wallets traded, and for how much, is public on-chain; of the detail the chain holds only a fingerprint, and the detail itself stays with you and travels sealed to your counterparty, private unless the terms you trade on make it public. Income: a buyer can check any piece of it against that fingerprint, so you can sell it to strangers, on terms you set, as an ordinary trade; the data the platforms live on becomes your income. Your filings and your evidence are byproducts of the trade too: every trade leaves signed evidence of what was agreed, what each side attested and what was paid, there for your books and taxes, and for a regulator or a court to read.",
    },
    {
        line: "Designers are rewarded by use, so they bring their own communities.",
        fact: "Figaro gives users nothing for joining; it rewards designers. Once a process closes, it counts as one use of the one process design its first order names. The designers of process designs are rewarded in florins, the protocol's own token, by how much they are used. So designers build their own communities and bring their own buyers and sellers, often around a token of their own whose holders capture that economy's value.",
    },
];

// What the protocol composes with — other protocols and contracts, never the
// network it is deployed on (a network is a deployment fact, and belongs to
// the deployments table) — each mark from the project's own brand assets,
// unaltered, linking to the project. The "Other protocols" half of "What it
// composes with".
const COMPOSES_WITH: { name: string; href: string; src: string; note: string }[] = [
    { name: "IPFS", href: "https://ipfs.tech", src: "/built-with/ipfs.svg", note: "Holds the designs of clauses, agreements and process designs, and members' profiles; the chain keeps their fingerprints." },
    { name: "Uniswap", href: "https://uniswap.org", src: "/built-with/uniswap.svg", note: "Swaps another token into the process's denomination for a bond, in the same transaction as the commit." },
    { name: "XMTP", href: "https://xmtp.org", src: "/built-with/xmtp.svg", note: "One channel a buyer and each seller coordinate on." },
    { name: "Disperse", href: "https://disperse.app", src: "/built-with/disperse.png", note: "Lets a wallet split what it was paid, after resolution." },
    { name: "Kleros", href: "https://kleros.io", src: "/built-with/kleros.svg", note: "One arbitration forum: it rules on a process's evidence, and the buyer resolves." },
    { name: "Succinct", href: "https://succinct.xyz", src: "/built-with/succinct.svg", note: "Proves many trades at once, so their buyers' resolutions go through in one transaction." },
];

// Off-chain, a process composes with the legal and regulatory norms a trade
// meets in the world — the data it leaves satisfies them. Named as facts, not
// products, so they carry no mark; an open category, not a fixed roster.
const COMPOSES_WITH_OFF_CHAIN: string[] = [
    "EU electronic invoice",
    "ESG reporting",
    "GDPR",
    "taxation",
];

export default function Home() {
    return (
        <>
            <MarketingHero
                title="My word is my bond"
                lead="Figaro is a decentralized, permissionless protocol of general purpose, as TCP/IP is, on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them, and anyone can build an economy of their own on it."
            >
                <p className="mt-6 text-base text-ink-body leading-relaxed max-w-2xl">
                    Today, working with strangers needs someone in the middle, because nothing makes a stranger keep their word before the work is done. So you join something someone else runs: an employer, a platform, a marketplace. Because they run it, they set the rules, take a cut, keep the data your work produces, and can shut you out. When something goes wrong, someone in authority sorts it out afterwards, if you can reach them.
                </p>
                <p className="mt-4 text-base text-ink-body leading-relaxed max-w-2xl">
                    Figaro removes the reason for the middle. Three things do the work someone in the middle does today, and none of them does it alone. The terms, written and signed before the work by the buyer and each seller, give the work its direction and say what each person owes. One closing pays every seller at once, so nobody is paid until everybody is, and every seller has a reason to see every other seller finish. And a bond, tokens each side locks before the work, lines people up, each seller standing behind the work done before it. Together they make keeping your word the better move, so nobody has to stand between you and a stranger.
                </p>
                <p className="mt-4 text-base text-ink-body leading-relaxed max-w-2xl">
                    Because nobody has to, a community can write its own rules once and publish them as processes, for a market, a cooperative or a mutual-aid group, whatever its politics, and anyone can use them, anywhere, with nobody running them. Because nobody runs them, nobody takes a cut or keeps your data, and nobody can refuse you the rules. So you keep what others hold for you today: whom you work with and on what terms; what you are paid in, including your community&rsquo;s own token; and your data, which becomes your evidence, your books and your filings, and is yours to sell, on the terms you signed. And because the promise is made good before the work, a problem can be put right before the buyer closes, while every bond stays locked; an arbitration forum or a court can still rule on the trade&rsquo;s evidence while it stays open.
                </p>
                <p className="mt-4 text-base text-ink-body leading-relaxed max-w-2xl">
                    Each side locks twice the value of what changes hands: for a job worth 100, the buyer locks 200 and the seller locks 200, and a later seller locks more, because it stands behind all the work done before it. Only the buyer closes, once, for everyone: each seller is paid and its bond is refunded, and the buyer&rsquo;s bond is refunded less what it paid. A buyer who takes the work and never closes leaves its own 200 locked, where closing would have cost it 100.
                </p>
                <p className="mt-4 text-base text-ink-body leading-relaxed max-w-2xl">
                    Build on it. Write the terms a trade runs on, compose them into processes, pick the token, and publish without asking anyone. Sellers bind your processes, buyers select them, and you are rewarded by how much they are used. Whoever trades on them keeps what they earn and the data they produce.
                </p>
                <p className="mt-8 text-body-lead text-ink-heading font-medium max-w-2xl">
                    It is safe because it is proved.
                </p>
                <Doors testId="home-doors" className="mt-6" />
            </MarketingHero>

            <section className="container mx-auto px-6 pb-20 max-w-3xl">
                <div className="border-t border-default pt-10">
                    <h2 className="text-heading-h2 text-ink-heading mb-5">The problem</h2>
                    <p className="text-base text-ink-body leading-relaxed">
                        Every network collects rent from the people who depend on it, and you depend on many: the railroads and the highways, the power grid, the airlines, the exchanges and the asset managers, ride hailing, subscriptions, and now the cloud. Rent is where the money is. From the Arab Spring to the streets of the West, people have organized against it on those same networks.
                    </p>
                    <p className="mt-4 text-base text-ink-body leading-relaxed">
                        Whoever runs the institutions you depend on holds the power to influence outcomes in your life. Fewer people trust them each year, and the protests that social media organized in the Arab Spring now fill the streets from Indonesia to France. Whether you want the state&rsquo;s institution in the middle or the market&rsquo;s, you have had to pick a side on one line from left to right. Many want an alternative and do not agree on what it is: some will not accept anyone in the middle, and some will not accept a market in data, in dispute resolution, in infrastructure. On Figaro, that choice is written into the terms of each trade, and you make it every time you trade.
                    </p>
                    <p className="mt-4 text-base text-ink-body leading-relaxed">
                        The way we read it, your life runs on a network of infrastructures, and whoever runs one holds power over everyone on it. The platform companies run more of them each year: they take a cut of what you earn, set the rules, keep the customers and the data you produce, and the largest have grown too big to fail. The AI build-out concentrates it further: a handful of companies are building the machines that do the work of brains, as earlier machines did the work of muscle, and the product you use becomes the one you depend on.
                    </p>
                </div>

                <div className="mt-16 border-t border-default pt-10">
                    <h2 className="text-heading-h2 text-ink-heading mb-5">A fix</h2>
                    <p className="text-base text-ink-body leading-relaxed">
                        Bitcoin was the first economic system whose rules are all public, so anyone can read them: several markets held together with no central operator. Ethereum made such systems easier to build. Figaro inherits the security of the chain it runs on and gives anyone a primitive to build and use economic systems of their own.
                    </p>
                    <p className="mt-4 text-base text-ink-body leading-relaxed">
                        Figaro is a fix, not the fix: nobody owns it, so nobody collects rent. It is transparent, verifiable, permissionless infrastructure running on a decentralized blockchain, and it secures the two assets the networks have always taken from you: what you earn, and the data you produce. It does this by making a promise good before the trade.
                    </p>
                    <p className="mt-4 text-base text-ink-body leading-relaxed">
                        No one in the middle holds power over the outcome. The smart contracts run on any EVM-compatible blockchain and take nothing from a trade: the chain computes the bonds, the payments and the refunds, and what the terms are, whom to trade with and when to close are each a party&rsquo;s decision. It brings the cost of the party in the middle down to the cost of gas, plus the time value of the tokens locked while the trade is open.
                    </p>
                    <p className="mt-4 text-base text-ink-body leading-relaxed">
                        Buyers and sellers find each other in the{" "}
                        <Link href="/discover" className="text-ink-heading font-medium hover:underline">
                            public registry of members
                        </Link>
                        , each listed with a live stake, and in the communities that build on Figaro, through{" "}
                        <Link href="/communities" className="text-ink-heading font-medium hover:underline">
                            the processes designers have published
                        </Link>
                        ; no marketplace stands between them.
                    </p>
                </div>

                <Doors testId="home-doors-after-fix" className="mt-12 border-t border-default pt-10" />

                <h2 className="mt-16 text-heading-h2 text-ink-heading mb-8">What changes for you</h2>
                {FRAMES.map((c, i) => (
                    <div
                        key={c.line}
                        className={`border-t border-default pt-10 ${i > 0 ? "mt-12" : ""} grid grid-cols-1 md:grid-cols-2 gap-x-10 gap-y-6 items-center`}
                    >
                        <div className={`flex flex-col ${i % 2 === 1 ? "md:order-2" : ""}`}>
                            <h3 className="text-heading-h3 text-ink-heading mb-2">{c.line}</h3>
                            <p className="text-base text-ink-body leading-relaxed">{c.fact}</p>
                        </div>
                        <div className={i % 2 === 1 ? "md:order-1" : ""}>
                            <WholeStripFrame n={i + 1} />
                        </div>
                    </div>
                ))}
                <p className="mt-12 text-base text-ink-body leading-relaxed">
                    Courts, firms and platforms remain. Figaro displaces them without completely substituting for them, and the data a trade leaves is there for their filing and reporting.
                </p>

                <div className="mt-16 border-t border-default pt-10">
                    <h2 className="text-heading-h2 text-ink-heading mb-8">What it composes with</h2>
                    <div data-testid="built-with">
                        <p className="text-sm text-ink-muted mb-4">Other protocols</p>
                        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-5">
                            {COMPOSES_WITH.map((b) => (
                                <li key={b.name}>
                                    <a href={b.href} target="_blank" rel="noopener noreferrer" title={b.name} className="flex items-center gap-2 text-sm text-ink-body hover:text-ink-heading">
                                        {/* eslint-disable-next-line @next/next/no-img-element -- a static export; the marks are local files */}
                                        <img src={b.src} alt={b.name} width={24} height={24} className="h-6 w-6 object-contain" />
                                        <span>{b.name}</span>
                                    </a>
                                    <p className="mt-1 text-sm text-ink-muted leading-relaxed">{b.note}</p>
                                </li>
                            ))}
                        </ul>
                    </div>
                    <div className="mt-10" data-testid="composes-with-off-chain">
                        <p className="text-sm text-ink-muted mb-4">Legal and regulatory norms</p>
                        <ul className="flex flex-wrap items-center gap-x-8 gap-y-4">
                            {COMPOSES_WITH_OFF_CHAIN.map((n) => (
                                <li key={n} className="text-sm text-ink-body">{n}</li>
                            ))}
                        </ul>
                    </div>
                </div>

                <div className="mt-16 border-t border-default pt-10">
                    <h2 className="text-heading-h2 text-ink-heading mb-5">Why it is safe</h2>
                    <p className="text-body-lead text-ink-heading font-medium leading-relaxed max-w-2xl">
                        It is safe because we can prove it, and since we can prove it, who we are does not matter. Only the proof does.
                    </p>
                    <p className="mt-4 text-base text-ink-body leading-relaxed max-w-2xl">
                        A trade runs in any ERC-20 token. One buyer and one or more sellers each lock a bond, twice what is at stake, in that token in a smart contract on a public blockchain: the buyer twice the payment and each seller twice the value through its order, so keeping your word is the better move. For example, a buyer pays a first seller 300 and a second seller 120. The first seller locks 600, twice 300; the second locks 840, twice 300 plus 120; the buyer locks 840, twice each payment. Only the buyer closes the trade; when it does, every seller is paid and every bond is refunded at once: the first seller receives its 600 back and its 300, the second its 840 back and its 120, and the buyer gets 420 back.{" "}
                        <Link href="/agents/worked-example" className="text-ink-heading font-medium hover:underline">
                            The whole example
                        </Link>
                        .
                    </p>
                    <p className="mt-4 text-base text-ink-body leading-relaxed max-w-2xl">
                        Nobody is paid until everyone is, so the sellers finish together with no boss in charge, and the reason a firm needed one goes with it. A stall is what the second mechanism is for: a seller that stalls holds up every other seller&rsquo;s payment and its own bond, and the buyer&rsquo;s bond stays locked until the buyer closes, so the other sellers press the one that stalls, the buyer wants the trade closed, and the stall is put right before the close. That pressure, from every side at once, is why no clock is needed.{" "}
                        <Link href="/kernel" className="text-ink-heading font-medium italic hover:underline">
                            Why, once the work is delivered, closing is the buyer&apos;s better move and delivering each seller&apos;s.
                        </Link>{" "}
                        The theorem is proved in{" "}
                        <Link href="/papers/asymmetric-bonding" className="text-ink-heading font-medium hover:underline">
                            Asymmetric Bonding and Buyer Dominance
                        </Link>
                        .
                    </p>
                    <p className="mt-4 text-base text-ink-body leading-relaxed max-w-2xl">
                        The proof is mathematics: the equilibrium&rsquo;s best replies are proof-checked in Lean 4, and the smart contracts are verified by Certora and Halmos and modeled in TLA+, beside Foundry&rsquo;s tests, Echidna&rsquo;s fuzzing and the differential fuzz of the Rust against the Solidity. The contracts are decentralized and permissionless, the code is open, and a bounty is published, with its terms, in{" "}
                        <a href="https://github.com/figaro-protocol/Figaro/blob/main/SECURITY.md#bug-bounty" className="text-ink-heading font-medium hover:underline">
                            SECURITY.md
                        </a>
                        . What each bench covers:{" "}
                        <Link href="/security" className="text-ink-heading font-medium hover:underline">
                            Security
                        </Link>
                        .
                    </p>
                    <p className="mt-4 text-base text-ink-body leading-relaxed max-w-2xl">
                        This website is one interface among any number, and FigaroCore runs without it or the registries.{" "}
                        <Link href="/about" className="text-ink-heading font-medium hover:underline">
                            Who is behind this
                        </Link>
                        .
                    </p>
                </div>

                <Doors testId="home-doors-close" className="mt-16 border-t border-default pt-10" />

                <p className="mt-12 text-body-lead text-ink-heading font-medium">My word is my bond.</p>
            </section>
        </>
    );
}
