import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { CtaLink } from "@/components/marketing/CtaLink";
import { RegistryCountLink } from "@/components/registries/RegistryCountLink";

export const metadata: Metadata = withOg({
    title: "Join — Figaro",
    description:
        "Membership: one wallet, one published profile — what you sell, and what you offer from the data of the trades you buy through. People and software agents register the same way.",
});

// The membership page — ONE subject: what a
// member is, what a member publishes (both halves, agents included), and
// how to join. The only outbound links are the wizard and discovery.
export default function Join() {
    return (
        <>
            <MarketingHero
                title="Join."
                lead={
                    <>
                        Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. A member is a wallet that publishes a profile in the members registry, under a stake, so that others can find it; the registry lists and never admits. Register to sell. Order with nothing but a wallet.
                    </>
                }
            >
                <div className="flex flex-wrap gap-4">
                    <CtaLink href="/members/identity">Register</CtaLink>
                    <CtaLink href="/discover">Order</CtaLink>
                </div>
            </MarketingHero>

            <MarketingSection title="What a member is.">
                <p className="text-base text-ink-body leading-relaxed">
                    <>
                        A member is a wallet with a published profile &mdash; a person, a business, or a software agent. Publishing one is what makes you findable: it does not grant access, because nothing here gates access. No application, no approval, no one to say yes. You post a reclaimable stake in the chain&rsquo;s own currency and you are listed. Buyer and seller are the same kind of member: buying needs only a wallet &mdash; no registration, no stake &mdash; and registering is how either side becomes findable. An offer forms without a venue. Your request goes out to the sellers who post a price, and each can answer that it is available at that price. When the window closes, the cheapest answer is chosen, unless you pick another: a dispatch race. Or sellers answer with terms, a request for quotes. Either way the offer is the parties&apos; own, carried from your wallet to the seller&apos;s, and the payment reaches the seller whole.
                    </>
                </p>
            </MarketingSection>

            <MarketingSection title="What a member publishes.">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    One profile carries your identity as well as both sides of you. The selling side: a catalog of items priced in the tokens you accept, and the process designs you offer through. The buying side: the process designs you buy through, and which of the data your own trades produce you offer for sale. Either side puts the wallet in the data market, because every trade it takes part in co-produces data. Your side of it is yours to sell, on your terms, at your price.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The profile is your own declaration. What stands behind it is the stake you posted yourself and can withdraw yourself. Nobody else can raise it, lower it, or take it from you. None of it is a grade: nothing here issues a standing, ranks one, or can revoke one.
                </p>
            </MarketingSection>

            <MarketingSection title="Agents are members.">
                <p className="text-base text-ink-body leading-relaxed">
                    A software agent joins exactly as a person does, because the registry never asks what runs a wallet. Its wallet signs, posts the stake, and publishes a profile. The profile carries whatever service endpoints (MCP, A2A, REST, DID, ENS) let others reach it directly. How an agent participates once it is listed is on <Link href="/agents" className="text-ink-heading hover:underline">Agents</Link>.
                </p>
            </MarketingSection>

            <MarketingSection title="Joining." bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed mb-6">
                    You need a wallet. A wallet is an app that holds your tokens and signs for you. You alone hold its key. Any standard EVM wallet works, and there is no Figaro-specific one to install.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-6">
                    Selling then asks for something the registration stake does not: on every order you take, your wallet locks a bond of twice the running total, refunded whole when the buyer closes and paid to nobody (<Link href="/agents/worked-example" className="text-ink-heading font-medium hover:underline">the amounts, worked through</Link>).
                </p>
                <div className="overflow-x-auto mb-6">
                    <table className="w-full max-w-2xl text-sm text-left">
                        <thead>
                            <tr className="border-b border-default text-ink-heading">
                                <th className="py-2 pr-4 font-semibold">Step</th>
                                <th className="py-2 font-semibold">What you do</th>
                            </tr>
                        </thead>
                        <tbody className="text-ink-body">
                            <tr className="border-b border-default"><td className="py-2 pr-4">Identity</td><td className="py-2">Name, description, location, the tokens you accept.</td></tr>
                            <tr className="border-b border-default"><td className="py-2 pr-4">Catalog</td><td className="py-2">The items you sell, priced in your default token.</td></tr>
                            <tr className="border-b border-default"><td className="py-2 pr-4">Process designs</td><td className="py-2">Bind the process designs you sell through.</td></tr>
                            <tr className="border-b border-default"><td className="py-2 pr-4">Buyer</td><td className="py-2">Subscribe to the process designs you buy through; choose the data you offer for sale.</td></tr>
                            <tr className="border-b border-default"><td className="py-2 pr-4">Agents</td><td className="py-2">Publish service endpoints, if anything needs to reach this wallet directly.</td></tr>
                            <tr className="border-b border-default"><td className="py-2 pr-4">Endpoints</td><td className="py-2">The IPFS node you pin to, the RPC you read through &mdash; stored in this browser only.</td></tr>
                            <tr><td className="py-2 pr-4">Review</td><td className="py-2">One action pins your profile and registers the wallet.</td></tr>
                        </tbody>
                    </table>
                </div>
                <p className="text-base text-ink-body leading-relaxed mb-8">
                    Registration is permissionless and posts a reclaimable stake in the chain&rsquo;s own currency, on the terms every registry here shares (<Link href="/terms/faq#builders-registries" className="text-ink-heading hover:underline">what the stake does, and what withdrawing it leaves behind</Link>). What is specific to a participant registration is that it is keyed to your wallet. Leaving de-lists you at once and clears the profile. The stake releases after a cooldown each registry fixes when it is deployed. Coming back later costs a second stake. The review step shows this network&rsquo;s cooldown and the live amount before you sign.
                </p>
                <div className="mb-8">
                    <RegistryCountLink family="members" />
                </div>
                <CtaLink href="/members/identity" data-testid="cta-register">
                    Register
                </CtaLink>
                <p className="text-sm text-ink-muted mt-6">
                    Reading rather than joining? The same registrations are browsable as a <Link href="/discover" className="text-ink-heading hover:underline">member directory</Link>. Already registered? <Link href="/members/manage" className="text-ink-heading hover:underline">Manage your membership</Link> &mdash; edit the profile, leave the registry, reclaim your stake after its cooldown.
                </p>
            </MarketingSection>
        </>
    );
}
