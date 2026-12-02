import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";

// One-screen marketing door: the hero states what the surface is; the full
// catalog (every contract with its ABI and install, the clause and agreement
// model, the per-chain deployment records with the tamper-check recipe, and
// every named revert) lives once in the builder documentation at
// /docs/protocol/contracts. Point to it, never fork it.
export const metadata: Metadata = withOg({
    title: "Specifications — Figaro",
    description:
        "The smart contracts of Figaro, a protocol on which strangers organize work and trade with no one above them — every contract, its install, the per-chain deployments, and every named revert — in the builder documentation.",
});

export default function Spec() {
    return (
        <>
            <MarketingHero
                title="The smart contracts, as a builder reads them."
                lead={
                    <>
                        Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. The terms of each trade stay with its parties, and only their fingerprint reaches the chain. The smart contracts hold the rest: the Core holds the one closing and each party&apos;s bond, the list of keys and the members registry list what designers and members publish, and the designer rewards count use and mint florins. Every contract is a permissionless primitive. No contract belongs to a dapp. Solidity 0.8.26. MIT, at{" "}
                        <a href="https://github.com/figaro-protocol/Figaro" target="_blank" rel="noopener noreferrer" className="underline">figaro-protocol/Figaro</a>.
                    </>
                }
            />

            <MarketingSection title="The contract catalog.">
                <p className="text-sm text-ink-body leading-relaxed">
                    Every contract with its ABI and install, the clause and agreement model, the per-chain deployment records, and every named revert an integrator can hit are in the <a href="/docs/protocol/contracts/" className="text-ink-heading font-medium hover:underline">builder documentation</a>.
                </p>
            </MarketingSection>
        </>
    );
}
