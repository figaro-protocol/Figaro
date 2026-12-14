import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";

// This page owns the florin's supply and allocation. The reward rule is the Designer rewards page's
// and the treasury is /dao's, each pointed at once and never re-derived here.
export const metadata: Metadata = withOg({
    title: "The florin — Figaro",
    description:
        "The florin is Figaro's own token, kept apart from the tokens processes run in: a unit two strangers can converge on when they share no other, and a utility token wherever a designer gates a process with it. One billion at most, its list of minters closed by a one-way latch. 600 million is reserved for the designers of process designs; 300 million is the DAO treasury, 70 million the founder's, 30 million supporters'.",
});

export default function Tokenomics() {
    return (
        <>
            <MarketingHero
                title="One billion florins, and where every one of them sits."
                lead={
                    <>
                        How many florins exist, who holds them and on what terms. Processes run in any ERC-20 token, and the protocol requires the florin for no trade and favors it in none. The florin is Figaro&apos;s own token, kept apart from those, and it exists for Figaro&apos;s growth: it rewards the designers whose process designs real trade runs. Nothing on this page is sold, priced, or promised: no florin earns yield, no florin is taken from anyone, and no florin votes on anyone&apos;s trade.
                    </>
                }
            />

            <MarketingSection title="The supply is closed by a one-way latch.">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A florin can only come into existence through a registered minter, and every minter carries a cap of its own. Registration checks the sum of all caps against the billion before a single florin is minted, so the plan cannot be over-committed even in principle; each mint then checks the minter&apos;s own cap and the billion again.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Two minters are ever registered. The rewards contract, at exactly 600 million. And the deploying wallet, once, for the 400 million genesis distribution &mdash; after which renouncing is permanent: no further minter can be registered, and the deploying wallet can never mint again. Its own allowance is spent to the last florin in the same run. What remains: 400 million minted and closed, 600 million reachable only through the rewards contract&apos;s per-period claims.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The cap and the latch are enforced by code. The market stance below is a different kind of thing: a commitment, enforced by nothing.
                </p>
            </MarketingSection>

            <MarketingSection title="Who holds what, on what terms.">
                <div className="overflow-x-auto mb-5">
                    <table className="w-full text-sm text-left">
                        <thead>
                            <tr className="border-b border-default text-ink-heading">
                                <th scope="col" className="py-2 pr-4 font-semibold">Held by</th>
                                <th scope="col" className="py-2 pr-4 font-semibold">Share</th>
                                <th scope="col" className="py-2 pr-4 font-semibold">Florins</th>
                                <th scope="col" className="py-2 font-semibold">Terms</th>
                            </tr>
                        </thead>
                        <tbody className="text-ink-body">
                            <tr className="border-b border-default">
                                <td className="py-2 pr-4">Founder</td>
                                <td className="py-2 pr-4">7%</td>
                                <td className="py-2 pr-4">70,000,000</td>
                                <td className="py-2">Genesis mint: retroactive financing for the design work already done. No rights of any kind &mdash; no ownership interest, no influence, no vote, no claim on what others produce. No vesting, no lockup.</td>
                            </tr>
                            <tr className="border-b border-default">
                                <td className="py-2 pr-4">Supporters</td>
                                <td className="py-2 pr-4">3%</td>
                                <td className="py-2 pr-4">30,000,000</td>
                                <td className="py-2">Friends, family, early supporters. Genesis mint, given, not sold: no ownership interest, no influence, no claim on what others produce. No vesting, no lockup.</td>
                            </tr>
                            <tr className="border-b border-default">
                                <td className="py-2 pr-4">DAO</td>
                                <td className="py-2 pr-4">30%</td>
                                <td className="py-2 pr-4">300,000,000</td>
                                <td className="py-2">The treasury, spent by human judgment. Genesis mint, operational from the first block.</td>
                            </tr>
                            <tr>
                                <td className="py-2 pr-4">Designers of process designs</td>
                                <td className="py-2 pr-4">60%</td>
                                <td className="py-2 pr-4">600,000,000</td>
                                <td className="py-2">A reserve, not a holding: minted only against counted use of process designs; each half-year with a counted use releases a thirty-second of what is left.</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A florin is a Schelling point, a unit strangers converge on because others do, and a utility token wherever a designer gates a process with it: the florin is then the door to that process. A process design may fix the florin as its token, so that every process run from it is priced and bonded in florins and a party takes part only with florins to bond and pay. The gate is a term the parties sign, and the token contract has no function for it. A florin carries no rights of any kind &mdash; no ownership interest in the protocol, no influence over it, no vote, and no claim on the value produced by the work of others. That is as true of the founder&apos;s and supporters&apos; florins as of any other. What a florin is, and why it is not a security, is argued once, in <Link href="/papers/florin-schelling-point-token" className="text-ink-heading font-medium hover:underline">The Florin: A Schelling-Point Token Issued at Zero</Link>.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Nothing here was sold: there was no sale, no round, and no offer of any kind. In place of a vesting schedule there is a standing position, written permanently into the token&apos;s own text: neither the DAO treasury nor the founder will ever sell, buy, or provide liquidity for the florin on any market.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    That stance is a commitment enforced by nothing on chain &mdash; its whole force is that a breach would be permanently legible beside the words. And it covers the founder&apos;s 70 million and the treasury&apos;s 300 million only: the supporters&apos; 30 million carries no such stance and is exposed as any holding is. What a florin is worth is a market question; this project makes no claim about it.
                </p>
            </MarketingSection>

            <MarketingSection title="The designers&apos; reserve.">
                <p className="text-base text-ink-body leading-relaxed">
                    The 600 million is not held by anyone waiting to be handed out. It is minted only when a designer claims a closed period&apos;s share against use the chain already holds. How use is counted, what each half-year releases and how a share is worked out are on <Link href="/rpgf" className="text-ink-heading font-medium hover:underline">Designer rewards</Link>, which owns that mechanism. What the treasury is for, and what continues once the reserve&apos;s releases end, is on <Link href="/dao" className="text-ink-heading font-medium hover:underline">The DAO</Link>. Nothing is minted when a trade resolves, and no levy on trade fills the reserve.
                </p>
                <p className="text-base text-ink-body leading-relaxed mt-5">
                    A count can be fabricated, and nothing prevents it. It costs gas, stakes that stand in public for the seasoning time, and a signed first order. In a half-year with other counted use, a fabricated count only takes a share of a release whose size it cannot change; in a half-year with none, it triggers that half-year&apos;s release. What answers it is public: every count is an event, holders price the florin knowing what was counted, and the DAO spends by judgment. What a fabricated count earns is florins, and a florin is an asset, never treated as currency. The protocol gives the florin no required use. In the project&apos;s reading, a judgment and no mechanism of the protocol, a florin&apos;s worth is read in a fiat currency and moves with the economy of those who hold and use it; a florin is worth what strangers who choose to hold and use it give for it, which the project expects from real trade in florins. Florins that reach a wallet with no reason to hold them weigh on that worth, so a fabricator collects a larger share of a token it is weighing on.
                </p>
            </MarketingSection>

            <MarketingSection title="The florin among the tokens a trade runs in." bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed">
                    A designer who publishes a process design may pin the unit every trade running it is denominated in &mdash; including a token of their own. Which unit a party was willing to accept is public, so a seller who took a community&apos;s token where a stablecoin was on the table has done something legible &mdash; support you can check against the chain. No operation of the protocol denominates in the florin, and nothing is cheaper, faster, or better secured for choosing it.
                </p>
            </MarketingSection>

        </>
    );
}
