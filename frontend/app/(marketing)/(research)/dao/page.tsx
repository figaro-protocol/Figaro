import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";

// One question: what is the DAO, what can it do, and what can it not do? The
// owner of the concept is docs/DAO.md. The order fee it receives a share of
// is told on Process designs: one link to it.
export const metadata: Metadata = withOg({
    title: "The DAO — Figaro",
    description:
        "A shared wallet that receives a share of the fee this site sends with each order, and spends it on what the network needs, by its signers' judgment. It governs its own wallet and nothing else: no commitment, bond or registration answers to it.",
});

export default function Dao() {
    return (
        <>
            <MarketingHero
                title="The DAO is a shared wallet. It spends, and it governs nothing."
                lead={
                    <>
                        The DAO is a multisig wallet held by several signers, and no contract names it. It receives 30% of the <Link href="/processes#order-fee" className="text-ink-heading font-medium hover:underline">order fee</Link> this site sends with each order on the direct path, and the designer&apos;s share of an order with no designer to pay.
                    </>
                }
            />

            <MarketingSection title="What it can do">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The DAO pays for what the network needs that no single party pays for. It spends in three ways. It can fund a grant, a bounty or another public good by an ordinary token transfer. It can pay a third party for work done, by an ordinary transfer that rests on trust, as any invoice does. It can buy as the buyer of a process, when the payment should be bonded and paid at the closing.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Every spend is the signers&apos; judgment, case by case, and no formula decides it. A decision is the signers&apos; act under the wallet&apos;s threshold, and the signer set changes only by the signers&apos; own act. No token carries a vote. The signers, the threshold and the addresses are recorded for each network when it deploys.
                </p>
            </MarketingSection>

            <MarketingSection title="What it cannot do" bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The DAO governs its own wallet and nothing else. Its signers can move the DAO&apos;s tokens. No act of theirs can touch a commitment, a bond, a registration in a registry or the closing of a process. Only the buyer of a process closes it.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The DAO cannot set the fee or raise it. The fee is this site&apos;s, a third of an order&apos;s gas at the base fee, sent in the same transaction as the order; the DAO&apos;s share comes only from orders that are sent, and no contract charges it. Its signers have no lever on the protocol to raise more.
                </p>
            </MarketingSection>
        </>
    );
}
