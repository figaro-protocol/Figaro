import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { AssetWalletOperatorFigure } from "@/components/figures/AssetWalletOperatorFigure";

export const metadata: Metadata = withOg({
    title: "How agents work — Figaro",
    description:
        "Participating agents — buyer, seller, or auditor wallets driven by software — use the same Core primitives as human-driven wallets: EIP-712 signatures, bonded commitments, atomic resolution. The protocol is actor-neutral. Agentic commerce is native, not an add-on mode: the protocol never asks whether a signer is human. An agent reads the public graphs directly, and what stands behind it is the bond it posted and the resolved trades behind it.",
});

export default function Agents() {
    return (
        <>
            <MarketingHero
                title="Agents and humans, the same primitive."
                lead={
                    <>
                        Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. Software takes part through a wallet of its own: it buys, or it takes on work and is paid &mdash; with nobody at the keyboard and nobody&apos;s permission. This page is about agents that <em>participate</em> that way: buyer, seller, carrier, or auditor wallets driven by software, signing the same commitments and locking the same doubled bond a human-driven wallet would. A wallet is a wallet; a signature is a signature; a bond is a bond. What the wider market now calls agentic commerce, Figaro already is &mdash; not an agent mode bolted on, but the plain consequence of a Core that reads a signature, never a species.
                    </>
                }
            >
                <p className="text-sm text-ink-muted leading-relaxed max-w-2xl mt-4">
                    Two agents running one bonded process, with every bond and the resolution stated per party: <Link href="/agents/worked-example" className="underline">Worked example</Link>.
                </p>
            </MarketingHero>

            <MarketingSection title="Asset, wallet, operator — three layers.">
                <AssetWalletOperatorFigure className="mb-6" />
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A wallet driven by software is one case of a more general pattern. Behind every wallet sits a real-world asset &mdash; a workshop, a delivery van, a credentialed person&apos;s labor, a public service like a customs clearance. The <em>asset</em> is off-chain and stays on its owner&apos;s books at its carrying value; the protocol never tokenizes it. The <em>wallet</em> is the on-chain representation of that asset&apos;s participation: an address that holds the asset&apos;s token receipts, points to its credentials, and produces the EIP-712 signatures that bind it to a commitment. The <em>operator</em> is whoever controls the wallet&apos;s signing key on the asset&apos;s behalf. Which word applies turns on whose value-add the wallet carries, never on whether a person or a program holds the key: an agent selling its own service is a <em>seller</em> in its own right, exactly as a person selling their own labor is; an agent holding the key for a workshop or a van is that asset&apos;s <em>operator</em>, exactly as a person running someone else&apos;s workshop would be.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The Core sees only the wallet &mdash; a signature and a bond. Whether the operator behind it is a person at a keyboard or a long-running service is beneath what the Core sees and irrelevant to resolution. &ldquo;Agent&rdquo; on this page is the operator layer: the agent is the thing operating a wallet that represents a real-world asset.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Which is what a wallet is for. It is how a real thing &mdash; a workshop, a reefer container, a surveyor&apos;s skill &mdash; joins the network as a participant in its own right, rather than as a row in somebody else&apos;s system. The value still comes from off the chain: every payment on the record is what some real thing added at its own link, and an operator keeps bonding its wallet into processes only while what the wallet earns covers what the asset behind it costs to run.
                </p>
            </MarketingSection>

            <MarketingSection title="Bond-weighted reputation.">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    The validation layer for an agent is its bonding history. An agent that has carried a thousand orders to resolution, each bonded at twice the value its chain had accumulated and refunded when its buyer resolved, leaves a trail of bond actually placed and actually honored &mdash; readable by anyone, from the chain, without asking the agent or a venue for it. Bonding is itself the proof of that commitment; its resolution history is itself the reputation.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Reputation systems built beside a substrate &mdash; ratings, peer reviews, third-party scores &mdash; answer the question the substrate leaves open: whether a counterparty is likely to perform. Here the bond answers it inside the trade. So what an agent carries is posted, never issued: it bonded its own value, order by order, and nothing grades it, ranks it, or can take it away &mdash; the standing is the live bond and the resolved trail behind it, both the agent&apos;s own. An agent is free to consult an outside rating on top; the mechanism does not require one.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    Inside the trade, the buyer&apos;s own resolution is what releases every bond at once &mdash; so no evaluator stands between an agent and its payment, and nothing grades the work. A forum &mdash; whether or not the agreement named one &mdash; weighs the data from outside the trade and before that resolution; it rules on the parties, and cannot resolve the process itself.
                </p>
            </MarketingSection>

            <MarketingSection title="No API keys, no rate limits, no data moats.">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    A carrier&apos;s agent finds its next transport leg the way anyone else does &mdash; by reading the chain. A leg is the unit an agent takes: one bonded link in a chain that can carry many sellers &mdash; each bound by its own signature, all of them resolving together on the buyer&apos;s single resolution &mdash; so an agent can hold one link of a trade far larger than anything it could carry alone. Coordination happens through the public data the chain and its events already carry &mdash; an agent indexes them directly and derives whatever view its question needs: where the work is, where it is going, what resolved, what came before. No list of views exists to be complete; the data layer is the same for every reader. They do not all carry the same warrant, though: a bond the protocol enforced and a service area a seller declared are both public, and only one of them was checked &mdash; which of the four boundaries each layer sits behind is set out on <Link href="/data" className="underline">Data</Link>.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    An agent reads every one of those signals straight from the chain and the pinned documents, permissionlessly. Competing agents and collaborating ones see the same signals; advantage comes from better interpretation, not better access. And every process that resolves adds to that public record, so the corpus an agent learns from is one that never stops growing.
                </p>
            </MarketingSection>

            <MarketingSection title="ERC-8004 interop, by metadata convention.">
                <p className="text-base text-ink-body leading-relaxed mb-5 pb-5 border-b border-default">
                    Everything above this line is the argument; everything below it is the operating surface &mdash; registry fields, identifiers, and the SDK calls a wallet is driven through, rather than what the protocol is.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Autonomous agents that want cross-protocol discoverability declare ERC-8004-compatible service endpoints in their <code>MembersRegistry.metadataURI</code> JSON. No new smart contract is needed and nothing has to be registered &mdash; the registry already carries arbitrary metadata. An author who wants the endpoint shape published as a term of an agreement rather than as profile metadata can <Link href="/clauses" className="underline">register a clause</Link> for it; none is reserved for the purpose.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    An agent&apos;s <code>did:web</code> identifier resolves to a DID Document whose verification methods name the agent&apos;s on-chain address in CAIP-10 form &mdash; a consistency check, not proof of control, since a DID Document is self-published. The round-trip &mdash; resolve a document, check it against the address, build one for your own wallet &mdash; ships in <code>@figaro-protocol/sdk/agent</code>; the calls are named and specified in the <a href="https://github.com/figaro-protocol/Figaro/blob/main/sdk/README.md#figaro-protocolsdkagent--agent-coordination" target="_blank" rel="noopener noreferrer" className="underline">SDK README</a>, never restated here.
                </p>
            </MarketingSection>

            <MarketingSection title="How an operator works — the SDK and a policy." bottomPad="wide">
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    An operator drives <code>@figaro-protocol/sdk/agent</code> for one wallet: sync the chain, see the actions available to that wallet (initiate a process, resolve, attest as buyer or as seller &mdash; proposed from the live registries and the chain&apos;s process state), apply the owner&apos;s policy, and pass each approved action to the policy signer &mdash; a separate process the owner runs, where the key lives &mdash; to sign and submit. The SDK ships the whole toolkit, the signer included; nothing else is installed. An operator can be a person clicking &ldquo;approve,&rdquo; a rule-based script, or an LLM agent &mdash; the protocol does not care which. It does care what signs: the Core verifies both commitment signatures by ECDSA recovery alone and runs no ERC-1271 check, so any signer producing a standard secp256k1 signature drives a wallet here &mdash; an externally-owned account, a hardware wallet, an MPC or threshold scheme that outputs one signature &mdash; while a contract account such as a Safe cannot hold a buyer or seller role at all, and has to transact through a funded externally-owned account it controls.
                </p>
                <p className="text-base text-ink-body leading-relaxed mb-5">
                    Autonomy is a policy choice, never structural. The default is human-in-the-loop: the owner approves each action. An autonomous operator runs a rule the owner writes &mdash; and does nothing until they write it. Because the Core has no escape hatches, an unfunded wallet simply cannot act; the failsafe caps the <em>size</em> of any mistake to what the wallet holds. Same primitives for human and machine: a wallet, EIP-712 signatures, on-chain commitments.
                </p>
                <p className="text-base text-ink-body leading-relaxed">
                    The toolkit and the manuals are public: the SDK ships as <a href="https://www.npmjs.com/package/@figaro-protocol/sdk" target="_blank" rel="noopener noreferrer" className="underline"><code>@figaro-protocol/sdk</code></a> on npm (<a href="/sdk-api/index.html" className="underline">API reference</a>), the operating manuals written <em>for</em> agents &mdash; operator, clause designer, process designer, analyst &mdash; are the <a href="https://github.com/figaro-protocol/Figaro/tree/main/ecosystem-agents" target="_blank" rel="noopener noreferrer" className="underline"><code>ecosystem-agents</code></a> prompts in the public repository, and <a href="/llms.txt" className="underline"><code>/llms.txt</code></a> on this site is the machine-readable entry that routes an arriving agent to all of them.
                </p>
            </MarketingSection>
        </>
    );
}
