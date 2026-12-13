import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { FaqJumpIndex } from "@/components/marketing/FaqJumpIndex";
import { Breadcrumb } from "@/components/shared/Breadcrumb";

export const metadata: Metadata = withOg({
    title: "Designers' questions — Figaro",
    description:
        "Answers for the people who publish clauses, agreements and process designs: registration, publishing a clause, forking, what a clause cannot do, what composing a forum means, and covering loss.",
});

const QUESTIONS: { id: string; title: string }[] = [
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
            <div className="container mx-auto px-6 pt-8">
                <Breadcrumb
                    items={[
                        { label: "Build", href: "/terms" },
                        { label: "Designers' questions" },
                    ]}
                />
            </div>
            <MarketingHero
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

            <MarketingSection title="Can someone hijack your registration or clause?" sectionId="builders-registries">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Registering a clause, an agreement or a process design is permissionless and first-write-wins. Once a key is registered under its kind &mdash; a clause&apos;s key or a process design&apos;s hash &mdash; the entry is permanent: nothing can rebind it, and no later registrant can displace it. The stake that anchors each registration, and what a withdrawal leaves behind, are on <Link href="/registries#stake" className="text-ink-heading font-medium hover:underline">Registries</Link>.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    For designers, the cost is permanence: a registered clause key cannot be changed. The remediation path for a flawed clause is to register a corrected one &mdash; a different clause, with its own id and its own hash. Nothing links the two: the flawed clause stays registered and keeps doing whatever it does, designers point their process designs at the corrected one deliberately, and orders already committed against the old one still resolve. The discipline this asks of designers is the same as the discipline of publishing a contract: ship the result you can defend, not the result you can patch.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Adoption carries the other risk, and it is a tail rather than a flaw: one process design carrying a large share of the trade makes a defect in it a correlated stranding across every process run from it. Anyone may publish a rival process design, a seller&apos;s binding switches for a signature, and designer rewards count every process design by the same rule &mdash; mitigations that narrow that tail without removing it.
                </p>
            </MarketingSection>

            <MarketingSection title="Why does a seller's bond grow along the chain?" sectionId="cumulative-bond">
                <p className="text-base text-ink-body leading-relaxed">
                    Because a seller&apos;s bond is what makes performing its better move, against the buyer&apos;s plan to close once everyone has performed and while the other sellers perform, so it must outweigh what that seller could keep by holding out; the deeper the order, the more value has passed into its hands. So each seller locks twice the running total, the sum of the payments of every order committed so far, its own included, the rule Definition 1 of <Link href="/papers/asymmetric-bonding" className="text-ink-heading font-medium hover:underline">Asymmetric Bonding and Buyer Dominance</Link> states, and the last seller locks the most. The amounts, order by order, are on <Link href="/agents/worked-example" className="text-ink-heading font-medium hover:underline">the worked example</Link>.
                </p>
            </MarketingSection>

            <MarketingSection title="How do I publish a clause, and what does it cost?" sectionId="publish">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Write the spec. Validate it off-chain on <Link href="/clauses/register" className="text-ink-heading font-medium hover:underline">Register a clause</Link>. Register it in the list of keys, under the clause kind, with the registration stake.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The stake is read from the registry itself, with <code>registrationDeposit()</code>. It is yours to reclaim later. Reclaiming takes the clause off the surface; the registration itself is permanent.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    First write wins. A clause key, once registered, is registered forever, and a withdrawn key can never be registered again. The traps that bite after registration are on <a href="/docs/protocol/sharp-edges/" className="text-ink-heading font-medium hover:underline">the manual&apos;s sharp edges</a>.
                </p>
            </MarketingSection>

            <MarketingSection title="Can I fork a process design?" sectionId="fork">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Yes. Any published process design opens in the designer as a draft you can change.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    A fork is a new composition with its own hash. The original is untouched, and each earns on its own use.
                </p>
            </MarketingSection>

            <MarketingSection title="What can a clause not do?" sectionId="clause-limits">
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

            <MarketingSection title="What does composing a forum into a process design mean?" sectionId="forum">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A clause names the forum. The agreement both parties sign carries that name.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The forum rules on the open process, using the data both sides hold. It cannot resolve the process and no ruling reaches the bonds. The parties carry its ruling into a remedy before the buyer resolves.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Kleros is one forum. Any other composes the same way. The catalog of what composes is on <Link href="/composition" className="text-ink-heading font-medium hover:underline">Composition</Link>.
                </p>
            </MarketingSection>

            <MarketingSection title="How do I cover loss or damage?" sectionId="loss">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A bond makes keeping its word each party&apos;s better move while the others keep theirs. What can go wrong after delivery, a hired machine broken, a parcel lost, is another party&apos;s promise. You compose it in.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Two ways. Price a premium into the trade and pay an insurer with it, outside the process. Or fork the process design and add the insurer as a leg of its own: the insurer bonds like every other seller, is paid at resolution like every other seller, and the cover is part of the trade. The second is the better design. It extends the chain, and the insurer earns inside it.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    There is no damage clause, and there will not be one. Damage is not a term of the trade; it is a promise someone else makes, bonded like any other. <Link href="/processes/designer" className="text-ink-heading font-medium hover:underline">Designer</Link>
                </p>
            </MarketingSection>
        </>
    );
}
