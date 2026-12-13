import type { Metadata } from "next";
import { calculateBonds } from "@figaro-protocol/sdk";
import { withOg } from "@/lib/shared/pageMetadata";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { Breadcrumb } from "@/components/shared/Breadcrumb";
import { BuyerSellerExchangeFigure } from "@/components/figures/BuyerSellerExchangeFigure";
import { ProcessExchangeFigure } from "@/components/figures/ProcessExchangeFigure";

// THE ONE PAGE THAT HOLDS THE BOND'S ARITHMETIC. Every other marketing page names
// the bond in one sentence at most and links here. Its reader is anyone sent to
// see the amounts; its question: what does each party lock, what does each get
// back, and what happens if someone stalls?
//
// Every amount is the SDK's arithmetic (`calculateBonds`, `calculateResolution`,
// sdk/src/bonds.ts), never typed: tests/lib/bondArithmeticIsTheSdks.test.ts
// fails a page that doubles a figure itself. The payments are the manual's
// worked process (docs-site/site/protocol/the-bond.mdx), so the first order is
// the figure's order. Each figure is stated per party: no total across parties
// is stated, since bonds summed across parties read as a cost, and every bond
// is refunded. The page owns what happens when someone stalls or the buyer never
// closes; the home page tells none of it.

/** The payments of the manual's worked process, in the order the orders are committed. */
const PAYMENTS = [100n, 50n, 30n];
/** The payment of the one order the first figure draws: the first order of that process. */
const PAYMENT = PAYMENTS[0];
const { buyerBond: BUYER_BOND } = calculateBonds(PAYMENT, PAYMENT);


export const metadata: Metadata = withOg({
    title: "One process, amount by amount — Figaro",
    description:
        "What each party locks before the work and gets back when the buyer closes, worked through for one order and for a process of three sellers, and what happens if someone stalls or the buyer never closes. Every amount is computed by the SDK's bond arithmetic.",
});

export default function WorkedExample() {
    return (
        <>
            <div className="container mx-auto px-6 pt-8">
                <Breadcrumb
                    items={[
                        { label: "Participate", href: "/participate" },
                        { label: "One process, amount by amount" },
                    ]}
                />
            </div>
            <MarketingHero
                title="One process, amount by amount."
                lead="This page shows what each party locks before the work and what it gets back when the buyer closes. It follows one order, in both of its states, then a process of three sellers."
            />

            <MarketingSection title="One order.">
                <p className="text-base text-ink-body leading-relaxed">
                    One buyer and one seller, and a payment of {PAYMENT.toString()} in the token of the process.
                </p>
                <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-6" data-testid="worked-example-two-states">
                    <figure className="border border-default rounded p-5">
                        <figcaption className="text-heading-h3 text-ink-heading mb-2">Everyone delivers.</figcaption>
                        <BuyerSellerExchangeFigure state="closed" payment={PAYMENT} className="mb-4" />
                        <p className="text-base text-ink-body leading-relaxed">
                            The buyer closes once, for everyone: each seller is paid and its bond is refunded, and the buyer&rsquo;s bond is refunded less what it paid.
                        </p>
                    </figure>
                    <figure className="border border-default rounded p-5">
                        <figcaption className="text-heading-h3 text-ink-heading mb-2">Someone stalls.</figcaption>
                        <BuyerSellerExchangeFigure state="open" payment={PAYMENT} className="mb-4" />
                        <p className="text-base text-ink-body leading-relaxed">
                            Until the buyer closes, every bond stays locked, the buyer&rsquo;s included, and nobody is paid; so every other seller has a reason to press the one that stalls and help put it right before the buyer closes. A buyer who takes the work and never closes leaves its own {BUYER_BOND.toString()} locked, where closing would have cost it {PAYMENT.toString()}. No clock releases a bond. An arbitration forum or a court can rule on the trade&rsquo;s evidence while it stays open; it rules on persons and cannot close the process.
                        </p>
                    </figure>
                </div>
            </MarketingSection>

            <MarketingSection title="Several sellers." bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    One process, three orders, committed in this order, with payments of {PAYMENTS.map((p) => p.toString()).join(", ").replace(/, ([^,]*)$/, " and $1")}. The buyer locks twice the payment of each order; each seller locks twice the running total, the sum of the payments of every order committed so far, its own included.
                </p>
                <figure className="border border-default rounded p-5 mb-5 max-w-xl" data-testid="worked-example-three-sellers">
                    <figcaption className="text-heading-h3 text-ink-heading mb-2">Three sellers, one closing.</figcaption>
                    <ProcessExchangeFigure payments={PAYMENTS} />
                </figure>
                <p className="text-base text-ink-body leading-relaxed">
                    The third seller is paid the least and locks the most, because by its turn the most off-chain value has passed into its hands: the work of every order before it, and its own. Every bond is refunded when the buyer closes, and none is ever forfeited to anyone. The buyer locks no payment beside its bonds: the payment is paid out of them, and the rest is refunded.
                </p>
            </MarketingSection>

        </>
    );
}
