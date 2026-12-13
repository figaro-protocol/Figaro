import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { CtaLink } from "@/components/marketing/CtaLink";
import { BuyerSellerExchangeFigure } from "@/components/figures/BuyerSellerExchangeFigure";

export const metadata: Metadata = withOg({
    title: "Figaro",
    description:
        "Figaro is a decentralized, permissionless protocol on which people who have never met work and trade together, with no one above them. Signed terms, one closing that pays every seller at once, and a bond each side locks before the work make keeping your word the better move, so you keep your terms, your whole payment and your data. The cost is gas.",
});

// THE HOME PAGE. Its reader is the designer who organizes a community's work through wallets,
// and the sellers and buyers that designer brings; beside them, the builder of software agents
// and the reader who checks. Its question: what is Figaro, what changes for me, and which door
// is mine? Six parts, in this order, one screen's worth each:
//   1. what Figaro is, in one sentence, under the tagline;
//   2. the problem, in three sentences: today you join something someone else runs, and why;
//   3. what changes for you: three things stand in for the middle, as equals and none alone
//      (the terms, the one closing, the bond last), so you keep three things, told as causes
//      in sentences, never as a table;
//   4. one amount in two states, everyone delivers and someone stalls, with the buyer who never
//      closes answered (two captioned blocks, each drawn by BuyerSellerExchangeFigure in its
//      state, the amounts from the SDK's bond arithmetic);
//   5. the three doors, each written for its own reader, rendered once, with one compact line
//      of what a process composes with under them;
//   6. why it is safe, short, linking /security; "My word is my bond." is the last words.
// The bond is never first. Platforms are named by function; no named trade and no named
// industry, because the activity the protocol carries is unbounded. Detail lives on the page
// that owns it (docs/README.md § "The marketing pages, one by one") and is linked, never told
// again here.

const DOORS: { label: string; line: string; href: string }[] = [
    {
        label: "Build",
        line: "Write the terms a trade runs on, compose them into processes, pick the token, and publish without asking anyone. Sellers bind your processes, buyers select them, and you are rewarded in florins by how much they are used.",
        href: "/terms",
    },
    {
        label: "Participate",
        line: "Buy from a member, or publish what you sell so buyers find you, yourself or through a software agent. You keep your whole payment and the data your work produces.",
        href: "/participate",
    },
    {
        label: "Research",
        line: "The theorem, the proofs, the benches and the code are public. The papers open the discussion in each discipline; contribute in your own local working group, without asking anyone’s permission.",
        href: "/research",
    },
];

// Other protocols a process composes with, each mark from the project's own brand assets,
// unaltered, linking to the project; the note is the mark's title. The whole open category,
// on-chain and off, is on /composition.
const COMPOSES_WITH: { name: string; href: string; src: string; note: string }[] = [
    { name: "IPFS", href: "https://ipfs.tech", src: "/built-with/ipfs.svg", note: "Holds the designs of clauses, agreements and process designs, and members' profiles; the chain keeps their fingerprints." },
    { name: "Uniswap", href: "https://uniswap.org", src: "/built-with/uniswap.svg", note: "Swaps another token into the process's token for a bond, in the same transaction as the commit." },
    { name: "XMTP", href: "https://xmtp.org", src: "/built-with/xmtp.svg", note: "One channel a buyer and each seller coordinate on." },
    { name: "Disperse", href: "https://disperse.app", src: "/built-with/disperse.png", note: "Lets a wallet split what it was paid, after resolution." },
    { name: "Kleros", href: "https://kleros.io", src: "/built-with/kleros.svg", note: "One arbitration forum: it rules on a process's evidence, and the buyer resolves." },
    { name: "Succinct", href: "https://succinct.xyz", src: "/built-with/succinct.svg", note: "Proves many trades at once, so their buyers' resolutions go through in one transaction." },
];

const KEEPS: { title: string; body: string }[] = [
    {
        title: "Whom you work with, and on what terms.",
        body: "A community writes its rules once and publishes them as processes, for a market, a cooperative or a mutual-aid group; anyone uses them, and nobody runs them. A person, a business, a machine or a software agent takes part through its own wallet.",
    },
    {
        title: "What you are paid in, and all of it.",
        body: "A process runs in any ERC-20 token, a community’s own among them. Nobody takes a cut: the cost is gas, and the time the bond is locked.",
    },
    {
        title: "Your data.",
        body: "The chain holds only a fingerprint; the content stays with you, travels sealed to your counterparty, and is yours to sell, on the terms your process sets. It is also your evidence and the source of your books.",
    },
];

const LINK = "text-ink-heading font-medium hover:underline";

export default function Home() {
    return (
        <>
            <MarketingHero
                title="My word is my bond"
                lead="Figaro is a decentralized, permissionless protocol on which people who have never met work and trade together, with no one above them."
            >
                <p className="mt-6 text-base text-ink-body leading-relaxed max-w-2xl">
                    Today, working with strangers needs someone in the middle, because nothing makes a stranger keep their word before the work is done. So you join something someone else runs: an employer, a platform, a marketplace. Because they run it, they set the rules, take a cut, keep the data your work produces, and can shut you out.
                </p>
            </MarketingHero>

            <section className="container mx-auto px-6 pb-20 max-w-3xl">
                <div className="border-t border-default pt-10">
                    <h2 className="text-heading-h2 text-ink-heading mb-5">What changes for you</h2>
                    <p className="text-base text-ink-body leading-relaxed">
                        Figaro removes the reason for the middle. Three things do the work someone in the middle does today, and none does it alone: the terms, signed before the work by the buyer and each seller; one closing that pays every seller at once, so nobody is paid until everybody is; and a bond each side locks before the work. Together they make keeping your word the better move. So you keep three things others hold for you today.
                    </p>
                    <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-6">
                        {KEEPS.map((k) => (
                            <div key={k.title}>
                                <h3 className="text-heading-h3 text-ink-heading mb-2">{k.title}</h3>
                                <p className="text-base text-ink-body leading-relaxed">{k.body}</p>
                            </div>
                        ))}
                    </div>
                </div>

                <div className="mt-16 border-t border-default pt-10">
                    <h2 className="text-heading-h2 text-ink-heading mb-5">What each side locks</h2>
                    <p className="text-base text-ink-body leading-relaxed">
                        For a job worth 100, the buyer locks 200 and the seller locks 200; a later seller locks more, because it stands behind the work done before it.
                    </p>
                    <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-6" data-testid="home-two-states">
                        <figure className="border border-default rounded p-5">
                            <figcaption className="text-heading-h3 text-ink-heading mb-2">Everyone delivers.</figcaption>
                            <BuyerSellerExchangeFigure state="closed" className="mb-4" />
                            <p className="text-base text-ink-body leading-relaxed">
                                The buyer closes once, for everyone: each seller is paid and its bond is refunded, and the buyer&rsquo;s bond is refunded less what it paid.
                            </p>
                        </figure>
                        <figure className="border border-default rounded p-5">
                            <figcaption className="text-heading-h3 text-ink-heading mb-2">Someone stalls.</figcaption>
                            <BuyerSellerExchangeFigure state="open" className="mb-4" />
                            <p className="text-base text-ink-body leading-relaxed">
                                Until the buyer closes, every bond stays locked, the buyer&rsquo;s included, and nobody is paid; so every other seller has a reason to press the one that stalls and help put it right before the buyer closes. A buyer who takes the work and never closes leaves its own 200 locked, where closing would have cost it 100. An arbitration forum or a court can rule on the trade&rsquo;s evidence while it stays open.
                            </p>
                        </figure>
                    </div>
                </div>

                <div className="mt-16 border-t border-default pt-10 grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-8" data-testid="home-doors">
                    {DOORS.map((d) => (
                        <div key={d.href} className="flex flex-col">
                            <p className="text-base text-ink-body leading-relaxed grow mb-4">{d.line}</p>
                            <div>
                                <CtaLink href={d.href}>{d.label}</CtaLink>
                            </div>
                        </div>
                    ))}
                </div>

                <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm text-ink-muted" data-testid="built-with">
                    <span>
                        A process composes with{" "}
                        <Link href="/composition" className={LINK}>
                            other protocols and with legal norms
                        </Link>
                        , such as
                    </span>
                    {COMPOSES_WITH.map((b) => (
                        <a key={b.name} href={b.href} target="_blank" rel="noopener noreferrer" title={b.note} className="flex items-center gap-2 text-ink-body hover:text-ink-heading">
                            {/* eslint-disable-next-line @next/next/no-img-element -- a static export; the marks are local files */}
                            <img src={b.src} alt={b.name} width={20} height={20} className="h-5 w-5 object-contain" />
                            <span>{b.name}</span>
                        </a>
                    ))}
                    <span>Courts, firms and platforms remain.</span>
                </div>

                <div className="mt-16 border-t border-default pt-10">
                    <h2 className="text-heading-h2 text-ink-heading mb-5">Why it is safe</h2>
                    <p className="text-base text-ink-body leading-relaxed max-w-2xl">
                        What secures a trade is proved, so{" "}
                        <Link href="/about" className={LINK}>
                            who stands behind Figaro
                        </Link>{" "}
                        does not matter; only the proof does. Why keeping its word is each party&rsquo;s better move is a theorem, proved in{" "}
                        <Link href="/papers/asymmetric-bonding" className={LINK}>
                            Asymmetric Bonding and Buyer Dominance
                        </Link>{" "}
                        and{" "}
                        <Link href="/kernel" className={LINK}>
                            told step by step
                        </Link>
                        , and its best replies are machine-checked in Lean 4. The Core&rsquo;s invariants are checked by Certora, Halmos and a TLA+ model; what each covers, and what none covers, is on{" "}
                        <Link href="/security" className={LINK}>
                            Security
                        </Link>
                        .
                    </p>
                    <p className="mt-4 text-base text-ink-body leading-relaxed max-w-2xl">
                        The Core has no admin, no pause and no upgrade. This website is one interface among any number.
                    </p>
                </div>

                <p className="mt-12 text-body-lead text-ink-heading font-medium">My word is my bond.</p>
            </section>
        </>
    );
}
