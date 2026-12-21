import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { CtaLink } from "@/components/marketing/CtaLink";
import { RegistryCountLink } from "@/components/registries/RegistryCountLink";

// This page answers one question for the designer: what a clause is, and which
// are registered. It holds the plain-words opener, what writing one needs as
// BULLETS, the live registry count, and the add-your-own invitation with EXACTLY
// ONE link to the register page. Which part of a spec reaches which hash is the
// manual's (/docs/protocol/clauses/), never retold here or on the register tool.
// Public/private data disposition belongs to /data, not here.
export const metadata: Metadata = withOg({
    title: "Clauses — Figaro",
    description:
        "A clause is what it is in a paper contract, one reusable term of an agreement, made verifiable: its spec is public and its fingerprint is registered on-chain. What a clause is, and which are registered.",
});

export default function Clauses() {
    return (
        <>
            <MarketingHero
                title="A contract clause, made verifiable."
                lead={
                    <>
                        What a clause is, and which are registered. A clause here is what a clause is in a paper contract: one reusable term a trade is built from &mdash; how a dispute escalates, how emissions get reported, how a delivery address is handled. Contrary to paper clauses, a Figaro clause is verifiable: its spec is a public document, identified by a hash over its own content and anchored on-chain, so what a trade&apos;s terms say can be checked, not asserted. A clause can include <Link href="/attestations" className="underline">attestations</Link> &mdash; evidence filed while the trade runs &mdash; but a clause is not an attestation.
                    </>
                }
            />

            <MarketingSection title="In plain words.">
                <p className="text-sm text-ink-body leading-relaxed">
                    Somebody writes a term once and publishes it; anyone whose agreement needs that term composes it in without writing it again, and nobody asks permission either way. A clause is data, not code &mdash; the terms of an agreement, written down so that a person and a program read the same document.
                </p>
            </MarketingSection>

            <MarketingSection title="Writing a clause.">
                <ul className="space-y-3 text-sm text-ink-body leading-relaxed list-disc pl-5">
                    <li>One JSON document: <code>clauseId</code>, <code>version</code>, <code>title</code>, <code>description</code>, and the <code>fields</code> the clause carries.</li>
                    <li>It passes the public well-formedness check &mdash; <code>parseClauseSpec</code> from <code>@figaro-protocol/sdk/clauses</code>, the same validator the registration form runs.</li>
                    <li>It is registered in the list of keys (<code>KeyRegistry</code>), under the clause kind &mdash; permissionless and first-write-wins &mdash; on the stake terms every registry here shares (<Link href="/registries#stake" className="underline">what the stake does, and what withdrawing it leaves behind</Link>). The binding is permanent per clause key, a fingerprint of what the parties sign: the hash of the spec without its <code>block</code>. Withdrawing moves the stake and the listing but never the clause &mdash; orders already committed against it still resolve. Exactly which part of a spec reaches which hash is in the <a href="/docs/protocol/clauses/" className="underline">manual</a>.</li>
                    <li>Nothing else, ever: a registered clause is immediately usable in agreements and resolvable.</li>
                </ul>
            </MarketingSection>

            <MarketingSection title="Registered clauses.">
                <p className="text-sm text-ink-body leading-relaxed mb-6">
                    Every clause declares the article it belongs to, and the registry explorer sorts and facets whatever is registered by that declaration rather than by any list kept here. Today the reference set runs through logistics, coordination and attestations, consent and credentials, data and emissions, to dispute resolution and the denomination. No single clause is mandatory: a designer composes each one or leaves it out, and an agreement composes at least one. The process&apos;s shape, which seller follows which, is no clause: in an agreement built from a design it is the agreement&apos;s own topology leaf, committed at signing under the <code>checkoutHash</code> that anyone can prove inclusion of on chain, and no attestation can name it.
                 Every registered clause has its own URL: <code>/registries#clause-&lt;clauseKey&gt;</code> lands on its row and opens the document as stored, with the anchored hash beside it.</p>
                <RegistryCountLink family="clauses" />
            </MarketingSection>

            <MarketingSection title="Add your own." bottomPad="wide">
                <p className="text-sm text-ink-body leading-relaxed">
                    Anyone who meets those requirements can register a clause. No permission, no gatekeeper. A clause earns nothing of its own: only a process design&apos;s designer takes a share of <Link href="/processes#order-fee" className="underline">the order fee</Link>.
                </p>
                <CtaLink href="/clauses/register" className="mt-5" data-testid="cta-register-clause">
                    Register a clause
                </CtaLink>
            </MarketingSection>

        </>
    );
}
