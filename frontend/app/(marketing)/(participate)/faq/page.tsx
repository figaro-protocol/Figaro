import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { FaqJumpIndex } from "@/components/marketing/FaqJumpIndex";
import { LayeredDefenseFigure } from "@/components/figures/LayeredDefenseFigure";
import { AssemblyFaqs } from "@/components/assemblies/AssemblyFaqs";
import { repositoryBlob } from "@/lib/shared/repository";

export const metadata: Metadata = withOg({
    title: "Before your first trade — Figaro",
    description:
        "The questions a buyer or a seller asks before a first trade: what you need in hand, who holds the tokens, how and when you are paid, what stands behind a trade if you disagree, what you sign, and what happens if you lose your key.",
});

// THE PARTICIPANT'S QUESTIONS — the buyer's and the seller's, before a first trade. Each answer is
// short and links the page that owns its subject: the amounts and the stall are
// /agents/worked-example's, the refusals /kernel's, the data /data/yours's, how buyers and sellers
// find each other /trade's. This page owns who holds the tokens, the layers of recourse with
// their figure, signing, lost keys, and what a participant needs in hand.
const QUESTIONS: { id: string; title: string }[] = [
    { id: "compatibility", title: "What do I need in hand?" },
    { id: "tokens", title: "Who holds the tokens while the trade runs?" },
    { id: "escrow", title: "Is this escrow?" },
    { id: "paid", title: "How and when am I paid?" },
    { id: "change", title: "Can I change my mind, or get a refund?" },
    { id: "stall", title: "What if one seller stalls?" },
    { id: "layers", title: "What if we genuinely disagree?" },
    { id: "signing", title: "Can this website lie about what I am signing?" },
    { id: "keys", title: "What if I lose my key?" },
    { id: "shutdown", title: "Can anyone freeze my tokens or shut this down?" },
    { id: "privacy", title: "What becomes public about me?" },
    { id: "tax", title: "Does this change my tax or legal position?" },
    { id: "deactivated", title: "Can I be deactivated?" },
    { id: "phone", title: "Does it work on a phone?" },
];

const LINK = "text-ink-heading font-medium hover:underline";
const P = "text-base text-ink-body leading-relaxed";

export default function Faq() {
    return (
        <>
            <MarketingHero
                title="Before your first trade."
                lead="The questions a buyer or a seller asks before a first trade, each answered short. Where another page owns the whole answer, the answer links it."
            />

            <MarketingSection bottomPad="default">
                <FaqJumpIndex groups={[{ heading: "Questions", questions: QUESTIONS }]} />
            </MarketingSection>

            <MarketingSection title="What do I need in hand?" sectionId="compatibility">
                <p className={P}>
                    A wallet, a little of the chain&apos;s own currency for gas, and enough of the token the process runs in to cover your own bond (<Link href="/agents/worked-example" className={LINK}>the amounts, worked through</Link>). Gas is the network&apos;s charge for each transaction. An order this site sends also carries an order fee, in the chain&apos;s own currency, from the wallet that sends it: a third of the gas the order takes on the direct path, at the base fee, 60% of it to the designer of the process design the order runs on, 30% to the DAO and 10% to the founder. On the direct path the fee goes in the same transaction as the commit. On the batch path the relay&apos;s operator draws it, with the order&apos;s share of the batch&apos;s gas, from an allowance your wallet grants for that order. The confirmation shows the fee and each address before your wallet opens. No contract charges it, and nothing is taken from the payment. Another token can be swapped in, in the same transaction as the commit. A process runs in one token, whose worth against anything else can move while the bonds are locked.
                </p>
            </MarketingSection>

            <MarketingSection title="Who holds the tokens while the trade runs?" sectionId="tokens">
                <p className={P}>
                    No one. At commit both bonds move into FigaroCore, the Core&apos;s smart contract, the payment carried inside the buyer&apos;s bond. The only path out is the closing the buyer signs: one call that pays every seller and refunds every bond. Code can have bugs; what has been done about that is on <Link href="/security" className={LINK}>Security</Link>.
                </p>
            </MarketingSection>

            <MarketingSection title="Is this escrow?" sectionId="escrow">
                <p className={`${P} mb-5`}>
                    No. The difference is who decides. In the arrangement you have in mind, a third party holds the value and rules on whether the condition was met. Nothing occupies that seat here: the contract cannot inspect the work, cannot take a side, and releases nothing but at the buyer&apos;s closing. Each bond is its party&apos;s own deterrent, never a pot the other side can win; why walking away never pays is on <Link href="/kernel" className={LINK}>Mechanism</Link>.
                </p>
                <p className={P}>
                    What this asks of the buyer: look at the work and decide, while its own bond is locked. Closing is terminal acceptance, and nothing inside the protocol reopens it. A seller can read a buyer&apos;s resolved processes from the chain before it signs; that is a history it checks, never a score the protocol issues.
                </p>
            </MarketingSection>

            <MarketingSection title="How and when am I paid?" sectionId="paid">
                <p className={P}>
                    When the buyer closes. In that one transaction every seller is paid and every bond is refunded, straight to each wallet, so nobody is paid until everybody is. With one closing, every seller keeps a reason to see a fault put right while the process is open.
                </p>
            </MarketingSection>

            <MarketingSection title="Can I change my mind, or get a refund?" sectionId="change">
                <p className={P}>
                    Before commit nothing has moved, and a signed order that is never committed lapses at its deadline. After commit there is no cancel and no reversal: a shortfall is put right before the buyer closes, not undone after. To unwind a trade, the seller sends the payment back as an ordinary transfer and the buyer closes; the refunds then leave both where they started.
                </p>
            </MarketingSection>

            <MarketingSection title="What if one seller stalls?" sectionId="stall">
                <p className={P}>
                    Every bond stays locked and nobody is paid until the buyer closes, and what that does to each party, a buyer who never closes included, is on <Link href="/agents/worked-example" className={LINK}>One process, amount by amount</Link>.
                </p>
            </MarketingSection>

            <MarketingSection title="What if we genuinely disagree?" sectionId="layers">
                <p className={`${P} mb-5`}>
                    There is no on-chain verdict. Five layers stand behind a trade. The inner three hold the bonds and the data: the chain, the smart contract, and the other sellers, whom the one closing gives a reason to help put a fault right.
                </p>
                <LayeredDefenseFigure className="mb-6" />
                <p className={P}>
                    The outer two act on the data from outside the trade: a forum the agreement names (Kleros is one), and the ordinary courts, always available. Each rules on persons. Neither can close the process or move a bond, and a judgment is enforced against the losing party&apos;s other assets. The argument is in <Link href="/papers/on-chain-evidence" className={LINK}>On-Chain Evidence, Off-Chain Adjudication</Link>.
                </p>
            </MarketingSection>

            <MarketingSection title="Can this website lie about what I am signing?" sectionId="signing">
                <p className={`${P} mb-5`}>
                    Not about a trade already committed: the Core checks both signatures against the agreement&apos;s fingerprint itself. The gap is the moment before you sign. A tampered page could show one document and ask your wallet to sign another&apos;s fingerprint. Two checks reach past the page, and you run both:
                </p>
                <ul className="space-y-3 text-base text-ink-body mb-5 ml-6">
                    <li>&mdash; <strong className="text-ink-heading font-medium">Before you sign.</strong> <code>scripts/verify-signed-agreement.mjs</code> recomputes the fingerprint from the document the page showed and the payload your wallet showed, and returns MATCH or MISMATCH. It needs developer tools; the recipe is in the <a href={repositoryBlob("sdk/README.md")} target="_blank" rel="noopener noreferrer" className={LINK}>SDK README</a>.</li>
                    <li>&mdash; <strong className="text-ink-heading font-medium">Afterwards.</strong> The audit page checks that each signature recovers to the address its order names: <Link href="/audit" className={LINK}>verify any trade yourself</Link>.</li>
                </ul>
                <p className={P}>
                    Both are detectors you run, not protection that runs for you.
                </p>
            </MarketingSection>

            <MarketingSection title="What if I lose my key?" sectionId="keys">
                <p className={`${P} mb-5`}>
                    The Core has no recovery path. A commitment needs a fresh signature from your key, so a buyer or a seller is an account that holds a key; a contract wallet cannot hold the role. Closing is checked against the buyer&apos;s address instead. So a buyer that installed an EIP-7702 delegation with a recovery authorization before losing its key can still close every open process; one that did not leaves the bonds locked for good.
                </p>
                <p className={P}>
                    Install the delegation while you still hold the key, since it cannot be added after; keep the recovery authorization where the same accident cannot reach it; and rehearse once with a small order, closing through the recovery path.
                </p>
            </MarketingSection>

            <MarketingSection title="Can anyone freeze my tokens or shut this down?" sectionId="shutdown">
                <p className={P}>
                    No address can halt the Core: it has no admin, no pause and no upgrade (<Link href="/kernel#refusals" className={LINK}>the refusals</Link>). A token whose own contract lets its issuer freeze addresses stays freezable by that issuer, inside a process or outside one; that comes with the token the parties chose. If the chain itself halts, closing halts with it.
                </p>
            </MarketingSection>

            <MarketingSection title="What becomes public about me?" sectionId="privacy">
                <p className={P}>
                    Your wallet address and its on-chain activity, linkable by anyone: pseudonymity, not anonymity. The content of your trades stays with you, and the chain holds only its fingerprint (<Link href="/data/yours#erasure" className={LINK}>your data, and what erasing it reaches</Link>).
                </p>
            </MarketingSection>

            <MarketingSection title="Does this change my tax or legal position?" sectionId="tax">
                <p className={P}>
                    No. A trade here carries the same obligations as any direct trade in your jurisdiction. Nothing on this site is legal, tax or financial advice. What the data lets you show a regulator, an auditor or a tax office is on <Link href="/data" className={LINK}>Evidence</Link>.
                </p>
            </MarketingSection>

            <MarketingSection title="Can I be deactivated?" sectionId="deactivated">
                <p className={P}>
                    No. Nobody can remove your wallet, your registration or your history; there is no operator to do it. Only you can withdraw your own registration stake, which takes you off the directory.
                </p>
            </MarketingSection>

            <MarketingSection title="Does it work on a phone?" sectionId="phone">
                <p className={P}>
                    Yes. Every page is built for a phone screen. Connect with a wallet app on the same phone and trade from the browser.
                </p>
            </MarketingSection>

            <AssemblyFaqs />
        </>
    );
}
