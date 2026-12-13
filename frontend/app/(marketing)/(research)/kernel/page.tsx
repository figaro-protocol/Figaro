import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { LockedFundsStateFigure } from "@/components/figures/LockedFundsStateFigure";
import { KERNEL_EQUILIBRIUM } from "@figaro-protocol/sdk";

// Every outcome on this page is rendered from the Core's equilibrium module,
// imported above, the one owner of those words; the theorem itself is the
// asymmetric-bonding paper's. The page carries no amount of a bond: the amounts
// live on /agents/worked-example alone. A guard fails a commit that retypes them here.
const EX = KERNEL_EQUILIBRIUM.example;

export const metadata: Metadata = withOg({
    title: "Mechanism — Figaro",
    description:
        "Why keeping its word is each party's better move: each side locks a bond before the work, only the buyer closes, and one closing pays every seller and refunds every bond.",
});

// FigaroCore's mechanism design, opened by the whole it serves: the lead names
// the three things at the root (the terms, the one closing, the bond, in that
// order) before the page sets out the last two. The state figure lives here, not
// on /security, which owns tests and results.
export default function Kernel() {
    return (
        <section className="container mx-auto px-6 pt-24 pb-16 max-w-2xl">
            <h1 className="text-heading-h1 text-ink-heading mb-3">
                How strangers keep their word.
            </h1>
            <p className="text-body-lead text-ink-muted mb-4">
                Why keeping its word is each party&apos;s better move. Three things do the work someone in the middle does today, and none does it alone: the terms each party signs before the work, one closing that pays every seller at once, and a bond each party locks.
            </p>
            <p className="text-body-lead text-ink-muted mb-8">
                This page sets out the last two, which a smart contract holds; the terms are on <Link href="/clauses" className="text-ink-heading font-medium hover:underline">Clauses</Link>, and the evidence a trade leaves is on <Link href="/data" className="text-ink-heading font-medium hover:underline">Data</Link>.
            </p>
            <h2 id="refusals" className="text-heading-h2 text-ink-heading mb-5">
                Three refusals.
            </h2>
            <ul className="text-base text-ink-body leading-relaxed mb-6 space-y-3">
                <li>
                    <strong className="text-ink-heading">Deterrence, never recovery.</strong> One event refunds a locked bond: the buyer&apos;s resolution, which refunds every bond in the process at once. Any other exit is the attack surface &mdash; whoever could trigger a refund gains a reason to walk away.
                </li>
                <li>
                    <strong className="text-ink-heading">No clock releases a bond.</strong> Once the bonds are locked nothing expires and nothing times out: the process stays open until the buyer resolves. The one timestamp sits earlier &mdash; a signed order carries a deadline, past which that offer can no longer be committed. So waiting alone never turns a standoff in anyone&apos;s favor.
                </li>
                <li>
                    <strong className="text-ink-heading">The 2&times; is the mechanism, not a setting.</strong> Both bonds are twice a figure the parties signed, and the doubling is what makes the mechanism work (the bonding paper, linked below, calls it constitutive).
                </li>
            </ul>
            <p className="text-base text-ink-body leading-relaxed mb-5">
                The rest is arithmetic, held by a smart contract running in the open, permissionless and decentralized. Each bond makes keeping its word its party&apos;s better move while the others keep theirs: the seller performs, and the buyer resolves once the work is delivered, so each can count on the other to finish (the proof is the asymmetric-bonding paper&apos;s, linked below). The buyer locks twice the payment; each seller locks twice the running total; the amounts, worked through, are on <Link href="/agents/worked-example" className="text-ink-heading font-medium hover:underline">the worked example</Link>.
            </p>
            <p className="text-base text-ink-body leading-relaxed mb-4">
                Why twice the value, and not the payment plus a small margin? Because at twice the value there is no amount that is clever to steal &mdash; the theorem and its proof are in <Link href="/papers/asymmetric-bonding" className="text-ink-heading font-medium hover:underline">Asymmetric Bonding and Buyer Dominance</Link>. What it comes to, for either side:
            </p>
            <div className="overflow-x-auto mb-5">
                <table className="w-full max-w-xl text-sm text-left">
                    <thead>
                        <tr className="border-b border-default text-ink-heading">
                            <th className="py-2 pr-4 font-semibold">If you&hellip;</th>
                            <th className="py-2 font-semibold">You end with&hellip;</th>
                        </tr>
                    </thead>
                    <tbody className="text-ink-body">
                        <tr className="border-b border-default"><td className="py-2 pr-4">honor the trade</td><td className="py-2">{EX.outcomes_plain.honor}</td></tr>
                        <tr><td className="py-2 pr-4">walk away</td><td className="py-2">{EX.outcomes_plain.walk_away}</td></tr>
                    </tbody>
                </table>
            </div>
            <p className="text-base text-ink-body leading-relaxed mb-5">
A bond left locked stays in the smart contract, reaching no one &mdash; nothing is seized, and nobody judges. Once the work is delivered, resolving pays the seller and refunds the buyer&apos;s bond less the payment; not resolving leaves the buyer&apos;s whole bond locked. A seller that performed waits for its payment with its own bond locked, so each seller has a reason to want the others to perform.
            </p>
            <p className="text-base text-ink-body leading-relaxed mb-5">
                For the trade&apos;s duration the bonded tokens stand idle. That is the honest price, and it weighs heaviest on whoever has the least to spare.
            </p>
            <h2 className="text-heading-h2 text-ink-heading mt-10 mb-5">
                Who resolves.
            </h2>
            <p className="text-base text-ink-body leading-relaxed mb-5">
                One rule decides who unlocks the smart contract: the buyer, and only the buyer. That is not an advantage held over the seller &mdash; the buyer&apos;s own bond is locked in the same smart contract. And because nothing resolves until the buyer signs, whatever the two sides agreed to is met first &mdash; a remake, a redelivery, whatever the terms demand &mdash; then the trade resolves.
            </p>
            <h2 className="text-heading-h2 text-ink-heading mt-10 mb-5">
                Two mechanisms, not one.
            </h2>
            <p className="text-base text-ink-body leading-relaxed mb-5">
                Neither mechanism is the other&apos;s consequence. The bonds are what make cheating lose on any single pair of hands. The one-resolver rule is what makes many pairs of hands resolve as one trade, all together or not at all. Bonds on their own would leave every pair separately secured and nothing tying them together &mdash; each would have to be refunded on its own terms; a resolver with nothing locked would simply be an authority. They compose in that order &mdash; the bonds secure each pair, the resolution carries the whole &mdash; and the composition is the machine.
            </p>
            <LockedFundsStateFigure className="my-8" />
            <h2 className="text-heading-h2 text-ink-heading mt-10 mb-5">
                More than two pairs of hands.
            </h2>
            <p className="text-base text-ink-body leading-relaxed mb-5">
                Most real work is not two people. The same move repeats: every contributor posts their own bond, each bonding against everything already added ahead of them, and the buyer&apos;s single all-or-nothing resolution holds the whole chain together &mdash; every bond is refunded, or none is. Nothing new arrives as the chain lengthens &mdash; no coordinator, no second mechanism: it is the same two-party arithmetic run once per link. The chains published as reusable shapes are listed on{" "}
                <Link href="/processes" className="text-ink-heading font-medium hover:underline">
                    Processes
                </Link>
                .
            </p>
            <p className="text-base text-ink-body leading-relaxed mt-10">
                The derivation is in <Link href="/papers/asymmetric-bonding" className="text-ink-heading font-medium hover:underline">Asymmetric Bonding and Buyer Dominance</Link>, and the smart contracts themselves are on <Link href="/core" className="text-ink-heading font-medium hover:underline">the Core&apos;s page</Link>.
            </p>
        </section>
    );
}
