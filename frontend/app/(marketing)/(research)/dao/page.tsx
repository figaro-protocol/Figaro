import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";

// One question: what is the DAO, what can it do, and what can it not do? The
// owner of the concept is docs/DAO.md. The designer rewards are a separate
// thing and are not told here: one link to the Designer rewards page. The
// florin's split is told on Tokenomics: the DAO's 300 million is stated once
// and linked.
export const metadata: Metadata = withOg({
    title: "The DAO — Figaro",
    description:
        "A shared wallet that holds 300 million florins from genesis and spends them to bootstrap the network, by its signers' judgment. It governs its own wallet and nothing else: no commitment, bond or registration answers to it.",
});

export default function Dao() {
    return (
        <>
            <MarketingHero
                title="The DAO is a shared wallet. It spends, and it governs nothing."
                lead={
                    <>
                        The DAO is a multisig wallet held by several signers, and no contract names it. It received 300 million florins at genesis, with no vesting and no unlock. Where that sits in the florin&apos;s supply is on <Link href="/tokenomics" className="text-ink-heading font-medium hover:underline">Tokenomics</Link>.
                    </>
                }
            />

            <MarketingSection title="What it can do">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The DAO exists to bootstrap: it pays for what the network needs before the network can pay for that itself. It spends in three ways. It can fund a grant, a bounty or another public good by an ordinary token transfer. It can pay a third party for work done, by an ordinary transfer that rests on trust, as any invoice does. It can buy as the buyer of a process, when the payment should be bonded and paid at the closing.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Every spend is the signers&apos; judgment, case by case, and no formula decides it. A decision is the signers&apos; act under the wallet&apos;s threshold, and the signer set changes only by the signers&apos; own act. A florin carries no vote. The signers, the threshold and the addresses are recorded for each network when it deploys.
                </p>
            </MarketingSection>

            <MarketingSection title="What it cannot do" bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The DAO governs its own wallet and nothing else. Its signers can move the DAO&apos;s tokens. No act of theirs can touch a commitment, a bond, a registration in a registry or the closing of a process. Only the buyer of a process closes it.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The DAO does not sell, buy or provide liquidity in the florin, on any market. That is a commitment stated in the florin&apos;s contract documentation, and no contract enforces it.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The DAO&apos;s life is its treasury. When the 300 million is spent, its governance passes to the community: donations sustain the DAO if the community wants it sustained, and otherwise it ends. It has no way to raise more from the protocol: no charge it can levy and no lever its signers can reach.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The designer rewards are a separate thing, with a reserve of their own, told on <Link href="/rpgf" className="text-ink-heading font-medium hover:underline">Designer rewards</Link>.
                </p>
            </MarketingSection>
        </>
    );
}
