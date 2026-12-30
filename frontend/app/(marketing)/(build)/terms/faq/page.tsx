import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { FaqJumpIndex, faqSection, type FaqQuestion } from "@/components/marketing/FaqJumpIndex";
import { PROSE_LINK } from "@/components/shared/proseLink";

export const metadata: Metadata = withOg({
    title: "Designers' questions — Figaro",
    description:
        "Answers for the people who publish clauses, agreements and process designs: registration, publishing a clause, forking, what a clause cannot do, what composing a forum means, and covering loss.",
});

const QUESTIONS: FaqQuestion[] = [
    { id: "builders-registries", title: "Can someone hijack your registration or clause?" },
    { id: "cumulative-bond", title: "Why does a seller's bond grow along the chain?" },
    { id: "publish", title: "How do I publish a clause, and what does it cost?" },
    { id: "fork", title: "Can I fork a process design?" },
    { id: "clause-limits", title: "What can a clause not do?" },
    { id: "forum", title: "What does composing a forum into a process design mean?" },
    { id: "loss", title: "How do I cover loss or damage?" },
];

export default function Faq() {
    return (
        <>
            <MarketingHero
                breadcrumb={[
                    { label: "Build", href: "/terms" },
                    { label: "Designers' questions" },
                ]}
                title="Designers' questions."
                lead={
                    <>
                        The questions a designer asks before publishing clauses, agreements and process designs that no other page answers. Each answer names where the full treatment is.
                    </>
                }
            />

            <MarketingSection bottomPad="default">
                <FaqJumpIndex groups={[{ heading: "Questions", questions: QUESTIONS }]} />
            </MarketingSection>

            <MarketingSection {...faqSection(QUESTIONS, "builders-registries")}>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Registering a clause, an agreement or a process design is permissionless and first-write-wins. Once a key is registered under its kind &mdash; a clause&apos;s key or a process design&apos;s hash &mdash; the entry is permanent: nothing can rebind it, and no later registrant can displace it. The stake that anchors each registration, and what a withdrawal leaves behind, are on <Link href="/registries#stake" className={PROSE_LINK}>Registries</Link>.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    For designers, the cost is permanence: a registered clause key cannot be changed. The remediation path for a flawed clause is to register a corrected one &mdash; a different clause, with its own id and its own hash. Nothing links the two: the flawed clause stays registered and keeps doing whatever it does, designers point their process designs at the corrected one deliberately, and orders already committed against the old one still resolve. The discipline this asks of designers is the same as the discipline of publishing a contract: ship the result you can defend, not the result you can patch.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Adoption carries the other risk, and it is a tail rather than a flaw: one process design carrying a large share of the trade makes a defect in it a correlated stranding across every process run from it. Anyone may publish a rival process design, and a seller&apos;s binding switches for a signature &mdash; mitigations that narrow that tail without removing it.
                </p>
            </MarketingSection>

            <MarketingSection {...faqSection(QUESTIONS, "cumulative-bond")}>
                <p className="text-base text-ink-body leading-relaxed">
                    Because a seller&apos;s bond is what makes performing its better move, against the buyer&apos;s plan to close once everyone has performed and while the other sellers perform, so it must outweigh what that seller could keep by holding out; the deeper the order, the more value has passed into its hands. So each seller locks twice the running total, the sum of the payments of every order committed so far, its own included, the rule Definition 1 of <Link href="/papers/asymmetric-bonding" className={PROSE_LINK}>Asymmetric Bonding and Buyer Dominance</Link> states, and the last seller locks the most. The amounts, order by order, are on <Link href="/agents/worked-example" className={PROSE_LINK}>the worked example</Link>.
                </p>
            </MarketingSection>

            <MarketingSection {...faqSection(QUESTIONS, "publish")}>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Write the spec. Validate it off-chain on <Link href="/clauses/register" className={PROSE_LINK}>Register a clause</Link>. Register it in the list of keys, under the clause kind, with the registration stake.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The stake is read from the registry itself, with <code>registrationDeposit()</code>. It is yours to reclaim later. Reclaiming takes the clause off the surface; the registration itself is permanent.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    First write wins. A clause key, once registered, is registered forever, and a withdrawn key can never be registered again. The traps that bite after registration are on <a href="/docs/protocol/sharp-edges/" className={PROSE_LINK}>the manual&apos;s sharp edges</a>.
                </p>
            </MarketingSection>

            <MarketingSection {...faqSection(QUESTIONS, "fork")}>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Yes. Any published process design opens in the designer as a draft you can change.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    A fork is a new composition with its own hash. The original is untouched.
                </p>
            </MarketingSection>

            <MarketingSection {...faqSection(QUESTIONS, "clause-limits")}>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A clause is a term and the shape of its data. It is one leaf in the agreement both parties sign.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    It cannot move tokens, call a contract, or change a bond. No contract validates its content, on the direct path or on the batch path. The SDK validates it against the spec before anyone signs.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Any registered clause is attestable and resolvable with no on-chain code of its own. That is by design, and permanent.
                </p>
            </MarketingSection>

            <MarketingSection {...faqSection(QUESTIONS, "forum")}>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A clause names the forum. The agreement both parties sign carries that name.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The forum rules on the open process, using the data both sides hold. It cannot resolve the process and no ruling reaches the bonds. The parties carry its ruling into a remedy before the buyer resolves.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Kleros is one forum. Any other composes the same way. The catalog of what composes is on <Link href="/composition" className={PROSE_LINK}>Composition</Link>.
                </p>
            </MarketingSection>

            <MarketingSection {...faqSection(QUESTIONS, "loss")}>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A bond makes keeping its word each party&apos;s better move while the others keep theirs. It does not stop a hired machine breaking or a parcel being lost. When that happens the seller makes it right before the buyer resolves, and the cover comes from the seller&apos;s own savings.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A seller builds those savings from its own trades. After a process resolves, it can split what it received in one transaction and send a share to a savings wallet it holds. The share goes to a wallet of the seller&apos;s own, never straight to a vault&apos;s address: a plain transfer to a vault credits nobody.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    There is no damage clause, and there will not be one. A clause that freed a bond would be an exit, and the Core has none. Cover does not come from a common pool or a loan either: tokens from outside that a seller need not restore would reward a seller that keeps the goods and declares them lost. What a design leaves out, and why, is in <a href="/docs/building/design-a-composition/" className={PROSE_LINK}>the manual on designing a composition</a>.
                </p>
            </MarketingSection>
        </>
    );
}
