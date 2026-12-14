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
    title: "Designer rewards — Figaro",
    description:
        "600 million florins reserved for the designers of the process designs the network runs: each seller of each resolved process is one count of its process design, each half-year with a counted use releases a thirty-second of the reserve left, and each design's share is its count over the period's total — the seasoning, the live-stake conditions and the claim, read from the smart contracts.",
});

// The rule on this page is read from the contracts: `src/rewards/UsageCounter.sol`
// (the gates and the tally), `src/rewards/RpgfMinter.sol` (the release and the
// claim) and `script/DeployBase.s.sol` (RELEASE_DIVISOR, SEASONING, PERIOD).
// The designer-rewards paper states an earlier rule and is not its source.
export default function DesignerRewards() {
    return (
        <>
            <MarketingHero
                title="Rewarded for what the network uses."
                lead={
                    <>
                        How the use of your process designs earns florins, and how you claim them. Publish a process design, and when resolved processes run from it you draw a share of 600 million florins &mdash; sixty percent of every florin that will ever exist &mdash; by a rule anyone can read in the smart contracts. Nobody applies, nobody decides, and nothing is taken from any trade to fund it. A clause and an agreement are registered under a stake too, and earn nothing from this reserve.
                    </>
                }
            >
                <p className="text-body-lead text-ink-muted max-w-2xl mt-4">
                    The conditions, up front. A seller counts only while its member stake is live and has stood unbroken for the seasoning time, 90 days at deploy, and a withdrawal restarts it; a process design counts only while its stake is live and its registration has stood as long. A use is counted after its process closes, never by the closing: one call for each seller, which any wallet may send, and the buyer&apos;s app sends them right after it closes. A count lands in the period open when it is sent. A process belongs to the period in which its first seller is counted; once a later period opens, a seller of it not yet counted adds nothing.
                </p>
            </MarketingHero>

            <MarketingSection title="Reward Terms &amp; Conditions.">
                <p className="text-base text-ink-body leading-relaxed mb-6">
                    Use is counted over 256 half-year periods. Each half-year in which at least one use was counted releases a thirty-second of the florins still in the reserve; the first such half-year releases 18,750,000. A half-year with no counted use releases nothing, and the reserve stays as it was. The release reads only what is left of the reserve, never how much use there was, so each release is smaller than the one before. Each period is claimable once it closes. Where the 600 million sits within the fixed billion is on <Link href="/tokenomics" className="text-ink-heading font-medium hover:underline">Tokenomics</Link>, which owns the supply side.
                </p>
                <ul className="space-y-3 text-base text-ink-body leading-relaxed list-disc pl-5">
                    <li>Only a process design earns. A resolved process counts under the one process design its first order names, by a provenance leaf the buyer and the first seller signed with the agreement; a first order with no such leaf credits no designer.</li>
                    <li>A process design&apos;s count in a period is the sellers it served there: one for each seller of each resolved process that names it. A process with three sellers is three counts, and one seller in three processes is three counts. The payment, the token and the number of distinct sellers never enter, and the same counts give the same total however they are split among process designs.</li>
                    <li>Your share is your process designs&apos; counts over the period&apos;s total count, times what the period releases, rounded down. Every new count lowers every other share in its period. The rule is the smart contract itself.</li>
                </ul>
                <p className="text-base text-ink-body leading-relaxed mt-6">
                    No contract can tell a real use from a fabricated one, and nothing prevents a fabricated count. A designer that controls a buyer wallet and staked seller wallets can close a process through which nothing passed, and each of its sellers counts. Staging it costs gas, a member stake for each seller wallet that stands in public for the seasoning time, a process design registered as long before, and a first order whose parties signed the leaf that names the design. In a half-year with other counted use, a fabricated count only takes a share of a release whose size it cannot change. In a half-year with none, it triggers that half-year&apos;s release, which would otherwise be zero. The stakes and the seasoning price fabrication; they do not prevent it, and no cap, weight, floor or reviewer is added. What answers it is public: every count is an event on the chain, so anyone can read what was counted and for whom; holders price the florin knowing what was counted; and the DAO spends by its signers&apos; judgment.
                </p>
                <p className="text-base text-ink-body leading-relaxed mt-6">
                    What a fabricated count earns is florins. A florin is an asset, never treated as currency, and the protocol gives the florin no required use. The rest is the project&apos;s reading, a judgment and no mechanism of the protocol. A florin&apos;s worth is read in a fiat currency and moves with the economy of those who hold and use it. A florin is worth what strangers who choose to hold and use it give for it, and the project expects that to come from real trade in florins. Florins that reach a wallet with no reason to hold them weigh on that worth, so a designer that fabricates counts collects a larger share of a token it is weighing on. The detail is in the <a href="/docs/token/designer-rewards/" className="text-ink-heading font-medium hover:underline">builder documentation</a>.
                </p>
                <RpgfValueLoopFigure />
                <p className="text-base text-ink-body leading-relaxed mt-6">
                    A designer reads its counts and claims a closed period&apos;s share at <Link href="/rewards" className="text-ink-heading font-medium hover:underline">Claim rewards</Link> &mdash; connected wallet required, permission from no one. To claim, you hold a live member stake and you are the wallet that registered each process design you name, with its stake still live. A claim names process designs for one closed period, in one call or several. A process design whose stake was withdrawn, or one named twice in the same call, makes the call fail; one already claimed for that period adds nothing, and the call mints for the rest. Withdrawing a process design&apos;s stake forfeits every closed period not yet claimed for it, so a designer claims before it withdraws. A claim never expires &mdash; a closed period waits as long as its designer does. The 600 million is never minted whole: the share of a process design whose stake was withdrawn before its claim, the rounding of each claim, and the part of the reserve still unreleased after the last period are never minted. The rule, with every call and every revert, is in the <a href="/docs/token/designer-rewards/" className="text-ink-heading font-medium hover:underline">builder documentation</a>.
                </p>
            </MarketingSection>

            <MarketingSection title="Where the other 400 million sits." bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed">
                    The florin&apos;s supply, who holds the rest of it and on what terms are on <Link href="/tokenomics" className="text-ink-heading font-medium hover:underline">Tokenomics</Link>; the treasury spent by human judgment is on <Link href="/dao" className="text-ink-heading font-medium hover:underline">The DAO</Link>.
                </p>
            </MarketingSection>

        </>
    );
}
