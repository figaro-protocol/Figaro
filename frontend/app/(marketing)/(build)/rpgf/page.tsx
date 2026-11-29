import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { RpgfValueLoopFigure } from "@/components/figures/RpgfValueLoopFigure";

// The designer-rewards page. Its route is an identifier and does not move.
// Hero + one terms section + closer. Beside it: Tokenomics owns THE TOKEN,
// The DAO owns THE BOOTSTRAP. Three concepts, three pages.
export const metadata: Metadata = withOg({
    title: "Designer Rewards — Figaro",
    description:
        "600 million florins reserved for the designers of the process designs the network runs, rewarded by a published formula anyone can check — the schedule, the two counters, the three-seller floor, seasoning, the ceiling and the live-stake condition.",
});

export default function DesignerRewards() {
    return (
        <>
            <MarketingHero
                title="Rewarded for what the network uses."
                lead={
                    <>
                        Publish a process design, and when resolved processes run from it you draw a share of 600 million florins &mdash; sixty percent of every florin that will ever exist &mdash; by a published formula anyone can check. Nobody applies, nobody decides, and nothing is taken from anyone to pay for it. A clause and an agreement are registered under a stake too, and earn nothing from this reserve. The conditions, up front. A process design with fewer than three distinct sellers counted in a period scores nothing in that period. A seller counts only while its member stake is live and has stood unbroken for the seasoning time, 90 days at deploy, and a withdrawal restarts it; a process design counts only while its stake is live and its registration has stood as long. When you claim, you hold a live member stake and the process design&apos;s stake is still live. A use is counted after its process closes, never by the closing: one call for each seller, which any wallet may send, and the buyer&apos;s app sends them right after it closes. A process belongs to the period in which its first seller is counted; once a later period opens, a seller of it not yet counted adds nothing.
                    </>
                }
            />

            <MarketingSection title="Reward Terms &amp; Conditions.">
                <p className="text-base text-ink-body leading-relaxed mb-6">
                    Use is counted over 256 half-year periods. The first eighteen carry budgets fixed at deployment, in three rising steps: 22.5 million in each of the first four, 30 million in each of the next six, and 41.25 million in each of the last eight, which is 15%, 30% and 55% of the reserve; the largest budgets wait for the longest history of use. The periods after them have no budget of their own. What a period does not allocate rolls into the next, and no period releases more than 41.25 million. A period allocates by count, at no more than a ceiling per unit of score. The ceiling opens at a value fixed at deploy; once a period&apos;s score asks more than the period releases, the ceiling falls toward the rate that period allocated per unit of score, by at most half in one step, and it never rises. Each period is claimable once it closes, from its own tally. Where the 600 million sits within the fixed billion is on <Link href="/tokenomics" className="text-ink-heading font-medium hover:underline">Tokenomics</Link>, which owns the supply side.
                </p>
                <ul className="space-y-3 text-base text-ink-body leading-relaxed list-disc pl-5">
                    <li>Only a process design earns. A resolved process is one use of the one process design its first order names, by a provenance leaf the buyer and the first seller signed with the agreement; a first order with no such leaf credits no designer.</li>
                    <li>Two numbers decide a score: the uses counted in the period, and the distinct sellers counted behind them. The score is the cube root of the uses times the square of the sellers, so breadth beats volume &mdash; fifty distinct sellers count for more than one seller fifty times. Payment size and the token never enter.</li>
                    <li>Your share is your process designs&apos; scores over everyone&apos;s, times what the period allocates; while the ceiling binds, each unit of score earns the ceiling whoever else scores. The rule is the smart contract itself.</li>
                </ul>
                <p className="text-base text-ink-body leading-relaxed mt-6">
                    The conditions in the lead are one guard, read from both ends: three distinct staked sellers is the smallest count neither one identity nor a colluding pair reaches, and staging it costs three member stakes held for the seasoning time and a process design registered as long before; a live stake required of designer and seller alike means farming the count &mdash; padding a tally with wallets you control &mdash; costs real stake for as long as the padding stands. The stakes, the seasoning and the ceiling price reward farming; they do not prevent it, and no cap, weight, or reviewer is added.
                </p>
                <RpgfValueLoopFigure />
                <p className="text-base text-ink-body leading-relaxed mt-6">
                    A designer reads their accrual and claims a closed period&apos;s share at <Link href="/rewards" className="text-ink-heading font-medium hover:underline">Claim rewards</Link> &mdash; connected wallet required, permission from no one. A claim names process designs for one closed period, in one call or several. A process design whose stake was withdrawn, or one named twice in the same call, makes the call fail; one already claimed for that period adds nothing, and the call mints for the rest. A period is claimable only after it closes, and a claim never expires &mdash; a closed period waits as long as its designer does. The 600 million is a ceiling: the share of a process design whose stake was withdrawn before its claim, the rounding of each claim, and what is still carried after the last period are never minted, and with thin use that carry can stay large. The formula itself &mdash; the two counters, the cube-root score, the ceiling &mdash; and what fabricating a score would cost are stated and derived in the <Link href="/papers/substrate-broadening-rpgf" className="text-ink-heading font-medium hover:underline">designer-rewards paper</Link>.
                </p>
            </MarketingSection>

            <MarketingSection title="Where the other 400 million sits." bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed">
                    The florin&apos;s supply is fixed at a billion, and this reserve is 600 million of it; the <Link href="/dao" className="text-ink-heading font-medium hover:underline">DAO&apos;s treasury</Link>, 300 million spent by human judgment on work the counter cannot see, is a different object from the use-rewarded reserve above. Who holds the rest, and on what terms, is the Tokenomics page&apos;s subject. A florin is a Schelling point and carries no rights of any kind. The whole split is readable on the chain.
                </p>
                <p className="text-base text-ink-body leading-relaxed mt-5">
                    The token these rewards are minted in &mdash; the supply and the latch that closes it, and each holding&apos;s terms &mdash; is on <Link href="/tokenomics" className="text-ink-heading font-medium hover:underline">Tokenomics</Link>.
                </p>
            </MarketingSection>

        </>
    );
}
