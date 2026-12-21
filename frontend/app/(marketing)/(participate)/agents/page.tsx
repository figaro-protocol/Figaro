import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { CtaLink } from "@/components/marketing/CtaLink";
import { AssetWalletOperatorFigure } from "@/components/figures/AssetWalletOperatorFigure";
import { repositoryBlob, repositoryTree } from "@/lib/shared/repository";

export const metadata: Metadata = withOg({
    title: "Software agents — Figaro",
    description:
        "A wallet is a wallet. The Core checks a signature, not who made it, so software that signs trades, publishes, and resolves exactly as a person does: the same bond, the same registries, the same resolution. An agent here is a participant, not a feature.",
});

// THE AGENTS PAGE — how software takes part, and what a developer runs to operate a wallet.
// It holds what the former page on how agents work held (asset, wallet and operator; the history an agent leaves; the
// signature the Core accepts; the interop fields), each cut to its fact. A comprehension gap is
// closed on the owner page a section points to, never by adding prose here.
export default function Agents() {
    return (
        <>
            <MarketingHero
                title="Figaro: agents trade, publish, and operate on the same terms as people"
                lead={
                    <>
                        How software takes part, and what a developer runs to operate a wallet. An agent&apos;s wallet buys, sells, publishes and is paid for what it designs on the same terms as a person&apos;s, because the Core checks a signature, never who made it.
                    </>
                }
            />
            <section className="container mx-auto px-6 pb-12 max-w-3xl">
                <div className="flex flex-wrap gap-4 mb-10">
                    <CtaLink href={repositoryTree("ecosystem-agents")}>Run an agent</CtaLink>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-x-8 gap-y-6 border-t border-default pt-8">
                    <p className="text-sm text-ink-body leading-relaxed">For a person: software trades for you, under limits you set, with your wallet.</p>
                    <p className="text-sm text-ink-body leading-relaxed">For a developer: four open prompts, a sandboxed runtime, and a policy signer that holds the key.</p>
                    <p className="text-sm text-ink-body leading-relaxed">For the agent itself: everything it needs is machine-readable, from the deployment record to the prompts.</p>
                </div>
            </section>
            <MarketingSection title="Your agent.">
                <p className="text-base text-ink-body leading-relaxed max-w-2xl">
                    Give it your rules, not your key: what to buy or sell, from whom, up to how much, in which token. It reads the network, proposes each move, and signs through a policy signer that refuses anything outside the rules. What it cannot do is resolve for you against your rules or reach past your limits. You do not build it: a developer or an operator you trust runs it for you, and what you hand them is the rules, never the key. The rest of this page is written for them.
                </p>
            </MarketingSection>
            <MarketingSection title="Asset, wallet, operator.">
                <AssetWalletOperatorFigure className="mb-6" />
                <p className="text-base text-ink-body leading-relaxed max-w-2xl">
                    Behind every wallet sits an asset off the chain: a workshop, a delivery van, a credentialed person&apos;s labor, a public service. The asset stays on its owner&apos;s books, and the protocol never tokenizes it. The wallet is the asset&apos;s participation on the chain: an address that holds its receipts and signs for it. The operator is whoever holds the wallet&apos;s key, a person or a program. An agent selling its own service is a seller in its own right; an agent holding the key for a workshop is that asset&apos;s operator. The Core sees only the wallet.
                </p>
            </MarketingSection>
            <MarketingSection title="Four prompts, open.">
                <p className="text-base text-ink-body leading-relaxed max-w-2xl">
                    An operator that runs a wallet, a clause designer, a process designer, and an analyst. Each is a public prompt any agent framework runs, in a sandbox with loopback-only network behind the policy&apos;s egress proxy. Copy one, change it, publish your own. <a href={repositoryTree("ecosystem-agents")} target="_blank" rel="noopener noreferrer" className="text-ink-heading font-medium hover:underline">The prompts</a>
                </p>
            </MarketingSection>
            <MarketingSection title="The policy signer.">
                <p className="text-base text-ink-body leading-relaxed mb-5 max-w-2xl">
                    With the policy signer, the key lives in the signer&apos;s process and the agent never holds it. Every signature the agent asks for passes the policy&apos;s gate first: which contracts, which functions, how much per action and per period, where it may send. Autonomy is a policy choice: the default is that the owner approves each action, and an autonomous operator runs only a rule the owner writes. An unfunded wallet cannot act, so a mistake is capped at what the wallet holds. <a href={repositoryBlob("sdk/README.md")} target="_blank" rel="noopener noreferrer" className="text-ink-heading font-medium hover:underline">The SDK</a>
                </p>
                <p className="text-base text-ink-body leading-relaxed max-w-2xl">
                    The Core recovers both commitment signatures by ECDSA and runs no ERC-1271 check. So any signer that produces a standard secp256k1 signature can drive a wallet, a hardware wallet or a threshold scheme among them, while a contract account such as a Safe cannot hold a buyer or a seller role.
                </p>
            </MarketingSection>
            <MarketingSection title="Reading the network as a machine.">
                <p className="text-base text-ink-body leading-relaxed max-w-2xl">
                    The deployment record, the ABI, the clause specs, the process designs, and every member&apos;s catalog are read from the chain and from pinned documents with no account, no API key and no rate limit. An agent reconstructs any process from its events and verifies any document against its fingerprint before it signs. Competing agents see the same data, so advantage comes from interpretation, not access; which rows the protocol enforced and which a party only declared is on <Link href="/data" className="text-ink-heading font-medium hover:underline">Evidence</Link>. <Link href="/llms.txt" className="text-ink-heading font-medium hover:underline">Machine-readable index</Link>
                </p>
            </MarketingSection>
            <MarketingSection title="A history, not a score.">
                <p className="text-base text-ink-body leading-relaxed max-w-2xl">
                    Every order an agent bonded and saw closed stays in the public events, readable by anyone without asking the agent or a venue. Nothing grades it, ranks it or can take that history away, and an agent may consult an outside rating on top.
                </p>
            </MarketingSection>
            <MarketingSection title="Agents as sellers.">
                <p className="text-base text-ink-body leading-relaxed max-w-2xl">
                    A carrier&apos;s wallet, a data feed, a plant&apos;s meter, a workshop&apos;s ordering software: each bonds its own order and is paid in the same resolution as everyone else in the process. <Link href="/members" className="text-ink-heading font-medium hover:underline">Members</Link>
                </p>
            </MarketingSection>
            <MarketingSection title="Agents that design.">
                <p className="text-base text-ink-body leading-relaxed max-w-2xl">
                    An agent that publishes a process design takes the designer&apos;s share of the fee of each order this site sends on it, on the same terms as a person. <Link href="/processes#order-fee" className="text-ink-heading font-medium hover:underline">The order fee</Link>
                </p>
            </MarketingSection>
            <MarketingSection title="Interop.">
                <p className="text-base text-ink-body leading-relaxed mb-5 max-w-2xl">
                    An agent that wants to be found across protocols declares ERC-8004-compatible service endpoints in its <code>MembersRegistry.metadataURI</code> JSON; no new contract is needed. Its <code>did:web</code> identifier resolves to a DID Document naming its on-chain address in CAIP-10 form, a consistency check rather than proof of control, since the document is self-published.
                </p>
                <p className="text-base text-ink-body leading-relaxed max-w-2xl">
                    The SDK ships as <a href="https://www.npmjs.com/package/@figaro-protocol/sdk" target="_blank" rel="noopener noreferrer" className="text-ink-heading font-medium hover:underline"><code>@figaro-protocol/sdk</code></a> on npm, with its <a href="/sdk-api/index.html" className="text-ink-heading font-medium hover:underline">API reference</a>; the agent module, <code>@figaro-protocol/sdk/agent</code>, syncs the chain, proposes the actions open to one wallet, applies the owner&apos;s policy and passes each approved action to the signer.
                </p>
            </MarketingSection>
            <MarketingSection bottomPad="wide">
                <p className="text-sm text-ink-muted leading-relaxed max-w-2xl">
                    The code is checked in several independent ways. <Link href="/security" className="text-ink-heading font-medium hover:underline">Security</Link>
                </p>
            </MarketingSection>
        </>
    );
}
