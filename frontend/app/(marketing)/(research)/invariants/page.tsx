import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";

export const metadata: Metadata = withOg({
    title: "Invariants — Figaro",
    description:
        "The nine facts FigaroCore cannot violate — asymmetric bonding, cumulative bonding, buyer dominance, atomic resolution, no escape hatches, direct resolution, single-token binding, dual-signed commitment, content-addressed order ids — each with what it means for you, and a note on how a report is bound to the signed agreement.",
});

// THE INVARIANTS PAGE — it states the nine invariants of FigaroCore (K-1 to K-9), the one place in the
// repo that lists them (docs/README.md § "Ownership Map"), in the general-public register, and nothing else is
// re-derived here: /kernel owns the mechanism derivation, /data owns the
// evidence, /composition owns what couples to the Core, /agents owns
// actor-neutrality, and the manual names the check behind each invariant.
export default function Invariants() {
    return (
        <>
            <MarketingHero
                title="Invariants."
                lead="The nine facts FigaroCore cannot violate, and what each means for you — not policies someone chose, not promises anyone keeps. Every trade depends on them, which is why the contracts that state them have no admin, no pause and no upgrade. Everything else the protocol does either follows from those nine or is built on top of them by somebody else."
            />

            <MarketingSection title="The nine.">
                <div className="space-y-4 text-base text-ink-body leading-relaxed max-w-prose">
                    <ol className="space-y-4 list-decimal pl-5">
                        <li>
                            <strong className="text-ink-heading">Asymmetric bonding.</strong> The buyer locks twice the payment; each seller locks twice the running total. <em>What it means for you:</em> honoring the trade is each party&apos;s best strategy against the other&apos;s &mdash; the first of the protocol&apos;s two Nash equilibria, not a promise. Once the work is delivered, resolving is strictly the buyer&apos;s best move whatever the seller is like; with that fixed, delivering is strictly each seller&apos;s best response.
                        </li>
                        <li>
                            <strong className="text-ink-heading">Cumulative bonding.</strong> A seller&apos;s bond covers everything already added ahead of it, not just its own line. <em>What it means for you:</em> a trade with six hands in it is secured the same way a trade with one is &mdash; no coordinator, and nothing new to trust as the chain gets longer.
                        </li>
                        <li>
                            <strong className="text-ink-heading">Buyer dominance.</strong> Only the buyer can close a trade. Nobody can close it for them, and nothing closes it on its own. <em>What it means for you:</em> whatever was agreed gets met first, because nothing resolves until the one paying says it is finished.
                        </li>
                        <li>
                            <strong className="text-ink-heading">Atomic resolution.</strong> When the buyer resolves, every order in the trade resolves in one transaction, or none of them does. <em>What it means for you:</em> nobody is paid while somebody else is left hanging &mdash; so everyone bonded in has their own reason to help put a fault right before the resolution. This is the second Nash equilibrium, among the sellers: each performs because the others do.
                        </li>
                        <li>
                            <strong className="text-ink-heading">No escape hatches.</strong> Committing and resolving are the only two moves the smart contract knows &mdash; no refund path, no timeout, no third party who can reach in. <em>What it means for you:</em> nothing can be pulled out of a trade by anyone outside it &mdash; and inside it, only the buyer&apos;s resolution moves anything &mdash; which is also why whatever is wrong gets put right before the resolution rather than argued about after it.
                        </li>
                        <li>
                            <strong className="text-ink-heading">Direct resolution.</strong> When the buyer resolves, the contract transfers each payment and each bond straight to its wallet. It keeps no internal ledger and no balance for anyone to withdraw later. <em>What it means for you:</em> nothing of yours waits inside the contract after the resolution.
                        </li>
                        <li>
                            <strong className="text-ink-heading">Single-token binding.</strong> A process runs in one token, fixed by its first commitment, and the contract refuses a later order in any other token. <em>What it means for you:</em> every bond and every payment of a trade is in the token you signed for.
                        </li>
                        <li>
                            <strong className="text-ink-heading">Dual-signed commitment.</strong> Each order is one commitment that the buyer and the seller both sign, and the contract checks both signatures before it locks a bond. <em>What it means for you:</em> no one can commit you to an order you did not sign.
                        </li>
                        <li>
                            <strong className="text-ink-heading">Content-addressed order ids.</strong> An order is known by a hash of its process and of the commitment that was signed, never by a number the contract hands out, and the same order cannot be committed twice. <em>What it means for you:</em> anyone who holds the signed commitment can recompute the order&apos;s identity.
                        </li>
                    </ol>
                    <p>
                        The revert or the transfer in <code>FigaroCore</code> that enforces each of the nine is named in the{" "}
                        <a href="/docs/verification/invariants/" className="text-ink-heading font-medium hover:underline">
                            builder documentation
                        </a>
                        .
                    </p>
                    <p>
                        <strong className="text-ink-heading">Beside the nine: a report is bound to the signed agreement.</strong> This is no invariant of <code>FigaroCore</code>; a separate Core contract, <code>AttestationCoordinator</code>, holds it. A party&apos;s report on its order is accepted only while the order is open and only against a clause of the agreement both parties signed, and the event carries only a fingerprint of the report&apos;s content. <em>What it means for you:</em> nobody can swap anything in underneath the data. A forum or a court reads what was recorded and signed. It does not have to reconstruct it.
                    </p>
                    <p>
                        They are facts, not rules. Nothing in the smart contract can suspend one, because there is nothing in the smart contract that could. The mechanism they state &mdash; why twice the value, and what walking away costs &mdash; is derived on{" "}
                        <Link href="/kernel" className="text-ink-heading font-medium hover:underline">
                            Mechanism
                        </Link>
                        . What the contracts stating them are tested against &mdash; a verification stack of independent benches, each from a different angle &mdash; is on{" "}
                        <Link href="/security" className="text-ink-heading font-medium hover:underline">
                            Security
                        </Link>
                        .
                    </p>
                    <p>
                        Nobody admits you, either. A wallet to sign with and a bond to lock are all any actor needs &mdash; a person, a business, or a piece of software, on the same footing; the full treatment is on{" "}
                        <Link href="/agents" className="text-ink-heading font-medium hover:underline">
                            Agents
                        </Link>
                        .
                    </p>
                </div>
            </MarketingSection>

            <MarketingSection title="What follows from them." bottomPad="wide">
                <div className="space-y-4 text-base text-ink-body leading-relaxed max-w-prose">
                    <p>
                        The chain holds a fingerprint of the agreement and nothing more; the evidence a trade leaves, and what stays in your hands, is on{" "}
                        <Link href="/data" className="text-ink-heading font-medium hover:underline">
                            Data
                        </Link>
                        . What composes with the Core, on the chain and off it, is on{" "}
                        <Link href="/composition" className="text-ink-heading font-medium hover:underline">
                            Composition
                        </Link>
                        .
                    </p>
                </div>
            </MarketingSection>
        </>
    );
}
