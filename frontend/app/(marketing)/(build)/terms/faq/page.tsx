import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { FaqJumpIndex } from "@/components/marketing/FaqJumpIndex";
import { RegistryLifecycleFigure } from "@/components/figures/RegistryLifecycleFigure";
import { KERNEL_EQUILIBRIUM } from "@figaro-protocol/sdk";

// The chain example — the mechanism page's trade shared by three sellers — has one
// owner, the SDK module imported above; a guard fails a commit that retypes it.
const CH = KERNEL_EQUILIBRIUM.example.chain;

export const metadata: Metadata = withOg({
    title: "Builders' FAQ — Figaro",
    description:
        "Answers for the people who publish clauses, agreements and process designs: registration and its stake, how the designer reward is computed and claimed, forking, what a clause cannot do, and what composing a forum means.",
});

const QUESTIONS: { id: string; title: string }[] = [
    { id: "builders-registries", title: "Can someone hijack your registration or clause?" },
    { id: "cumulative-bond", title: "Why does a seller's bond grow along the chain?" },
    { id: "agents", title: "Can software run a wallet here?" },
    { id: "publish", title: "How do I publish a clause, and what does it cost?" },
    { id: "rewards-how", title: "How are designer rewards computed and claimed, and when do they end?" },
    { id: "fork", title: "Can I fork a process design?" },
    { id: "clause-limits", title: "What can a clause not do?" },
    { id: "forum", title: "What does composing a forum into a process design mean?" },
    { id: "loss", title: "How do I cover loss or damage?" },
];

export default function Faq() {
    return (
        <>
            <MarketingHero
                title="Builders' FAQ."
                lead={
                    <>
                        Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. Three things do the work someone in the middle does today, and none does it alone: the terms each party signs before the work, one closing that pays every seller at once, and a bond each party locks. These answers are for the people who write the first of them and publish on Figaro: clauses, agreements and process designs. Each names what the protocol does, what it refuses, and where the full treatment is.
                    </>
                }
            />

            <MarketingSection bottomPad="default">
                <FaqJumpIndex groups={[{ heading: "Questions", questions: QUESTIONS }]} />
            </MarketingSection>

            <MarketingSection title="Can someone hijack your registration or clause?" sectionId="builders-registries">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Registering a clause, an agreement or a process design is permissionless and first-write-wins. Once a key is registered under its kind &mdash; a clause&apos;s key or a process design&apos;s hash &mdash; the entry is permanent: nothing can rebind it, and no later registrant can displace it. On the direct attestation path the chain validates no content shape &mdash; it merkle-binds each attestation to its signed agreement and content-hash-binds the evidence. The batch path binds the same hashes inside a proof and validates no content shape either. There are no per-clause validator contracts &mdash; any registered clause is attestable and resolvable with zero on-chain code changes.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Both registries &mdash; the list of keys (<code>KeyRegistry</code>), which holds clauses, agreements and process designs, each under its kind, and the members registry (<code>MembersRegistry</code>) &mdash; are anchored by the same anti-spam mechanism: a reclaimable stake &mdash; not the trade bond &mdash; staked intent, priced to deter spam, not a party&apos;s deterrent against its own defection. Nothing can seize it; withdrawing de-surfaces the registration and reclaims the stake &mdash; each family&apos;s own way, below (readers hide what carries no live stake), so polluting a registry costs the stake &times; the time it stayed surfaced. The amount is set per deployment &mdash; read it with <code>registrationDeposit()</code> on the registry you are registering against, never from a remembered constant.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    What a withdrawal leaves behind differs by family. A clause&apos;s, an agreement&apos;s or a process design&apos;s binding is permanent &mdash; orders already committed against it must still resolve &mdash; so only the stake and the surfacing move, in a single call with no waiting &mdash; though the protocol surface refuses the call while processes composed from the work are still in flight; the smart contract cannot count that, so the SDK and this site are what enforce it. A participant registration is keyed to a wallet instead, and leaving clears it: a clause, an agreement or a process design is a permanent publication; a participant is a live identity.
                </p>
                <RegistryLifecycleFigure className="my-8" />
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The participant case is why there is a cooldown. De-listing is immediate, but the ETH releases only after a delay fixed at deployment and published on-chain before anyone pays it &mdash; without the delay, a single stake could be walked through one identity after another, and a stake you can reclaim the instant you have used it prices nothing. Requesting again before claiming pools the pending amount and restarts the cooldown on all of it, and coming back costs a second stake; a released stake is claimable by its owner alone, with nobody&apos;s permission.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    For designers, the cost is permanence: a registered clause key cannot be changed. The remediation path for a flawed clause is to register a corrected one &mdash; a different clause, with its own id and its own hash. Nothing links the two: the flawed clause stays registered and keeps doing whatever it does, designers point their process designs at the corrected one deliberately, and orders already committed against the old one still resolve. The discipline this asks of designers is the same as the discipline of publishing a contract: ship the result you can defend, not the result you can patch.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Adoption carries the other risk, and it is a tail rather than a flaw: one process design carrying a large share of the trade makes a defect in it a correlated stranding across every process run from it. Anyone may publish a rival process design, a seller&apos;s binding switches for a signature, and designer rewards count every process design by the same rule &mdash; mitigations that narrow that tail without removing it.
                </p>
            </MarketingSection>

            <MarketingSection title="Why does a seller's bond grow along the chain?" sectionId="cumulative-bond">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Because a seller&apos;s bond is what makes performing its better move, against the buyer&apos;s plan to close once everyone has performed and while the other sellers perform, and so it must outweigh what that seller could keep by holding out. The deeper the order, the more value has accumulated through it, the most a holdout there could keep, so the larger its bond. Each seller bonds twice the cumulative value through its own order &mdash; everything committed before it, its own payment counted in &mdash; which is the rule Definition 1 of <Link href="/papers/asymmetric-bonding" className="text-ink-heading font-medium hover:underline">Asymmetric Bonding and Buyer Dominance</Link> states. The buyer bonds twice each payment, as that order joins.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    What the rule buys is an early link that is not bonded against work nobody has committed yet. Take the {CH.trade}-token trade the mechanism page splits three ways, in the order the sellers commit: {CH.legs[0].payment} to the first, {CH.legs[1].payment} to the second, {CH.legs[2].payment} to the third. The running total at each link is {CH.cumulative[0]}, then {CH.cumulative[1]}, then {CH.cumulative[2]}, so the three bonds are {CH.seller_bonds[0]}, {CH.seller_bonds[1]} and {CH.seller_bonds[2]} &mdash; {CH.seller_bonds_total} locked by the sellers together. The buyer bonds twice each payment as each order joins: {CH.buyer_bonds[0]} + {CH.buyer_bonds[1]} + {CH.buyer_bonds[2]} = {CH.buyer_total}. Bond every seller against the whole trade instead and each of the three locks {CH.if_every_seller_bonded_the_whole_trade.each}, {CH.if_every_seller_bonded_the_whole_trade.total} in all, with the seller adding {CH.legs[0].payment} at the start standing behind two contributions that were not yet in the process when it signed.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The weight lands at the other end instead. Whoever commits last carries everything already added and bonds against all of it, so the seller paid least locks the most. That is the design rather than an artifact of the ordering: the last link is the one with every earlier link&apos;s work behind it, and the bond says so. <Link href="/agents/worked-example" className="text-ink-heading font-medium hover:underline">The numbers, worked</Link>
                </p>
            </MarketingSection>

            <MarketingSection title="Can software run a wallet here?" sectionId="agents">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Yes, and nothing about the mechanism changes because of it. FigaroCore checks a valid ECDSA signature from an externally-owned account, and the check has no field for what produced it &mdash; so a program that signs for itself is a party here on exactly the terms a person is. What that leaves to be named is what the wallet stands for and who is holding its key on that thing&apos;s behalf: three layers &mdash; asset, wallet, operator &mdash; set out on <Link href="/agents/how" className="text-ink-heading font-medium hover:underline">How agents work</Link>.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The caveat is the one that applies to any wallet: the mechanism verifies a signature, not an identity. It cannot tell you whether the operator behind an address is what its profile claims, human or software &mdash; that assurance, where it exists, comes from the credentials a clause binds and checks against their issuing authority, not from the Core. And the word carries two senses, only one of which exists here. The operator <em>of a wallet</em> is whoever holds that one wallet&apos;s signing key &mdash; a person or a program, one participant among equals, and that is the sense used here and on Agents. The operator <em>of a platform</em> is the company that runs the venue two strangers meet in and takes a cut for standing between them &mdash; the sense Figaro has none of, since there is no venue in the middle to run.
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
                    First write wins. A clause key, once registered, is registered forever, and a withdrawn key can never be registered again. The traps that bite after registration are on <Link href="/pitfalls" className="text-ink-heading font-medium hover:underline">Sharp edges</Link>.
                </p>
            </MarketingSection>

            <MarketingSection title="How are designer rewards computed and claimed, and when do they end?" sectionId="rewards-how">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A fixed reserve of florins rewards the designers of process designs by counted use, and nothing else. No category, no weight, no vote. No contract can tell a real use from a fabricated one: the stakes and the seasoning price fabrication, and they do not prevent it.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Only a process design earns; a clause and an agreement earn nothing from the reserve. Each seller of a resolved process is one count of the one process design its first order names, once the seller&apos;s member stake and the design&apos;s registration have stood the seasoning time. A design&apos;s share of a period is its count over the period&apos;s total count. The conditions are on <Link href="/rpgf" className="text-ink-heading font-medium hover:underline">Designer Rewards</Link>.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Accrual runs in half-year periods, 256 in all. Each half-year with a counted use releases a thirty-second of the florins left in the reserve, and a half-year with none releases nothing. A closed period is claimed once for each process design on <Link href="/rewards" className="text-ink-heading font-medium hover:underline">Rewards</Link>, and a claim never expires. After the last period no use is counted, and the part of the reserve never released is never minted.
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
                    There is no damage clause, and there will not be one. Damage is not a term of the trade; it is a promise someone else makes, bonded like any other. <Link href="/assemblies/designer" className="text-ink-heading font-medium hover:underline">Designer</Link>
                </p>
            </MarketingSection>
        </>
    );
}
