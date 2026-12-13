import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { CtaLink } from "@/components/marketing/CtaLink";
import { RegistryCountLink } from "@/components/registries/RegistryCountLink";

// This page holds SIX things and nothing else: what a clause IS (a contract
// clause, verifiable; it may include attestations but is NOT an attestation);
// the § "In plain words" opener carrying the register-shift warning (the device
// is /processes', copied rather than re-invented); the writing requirements as
// BULLETS, never an exposé; the live registry COUNT plus a link into
// /registries (the inventory itself lives in the registry explorer); the
// hash-identity reference (§ "What the hash covers", the clause mirror of
// /processes' § "What the assembly hash covers" — it belongs on the concept
// page, never forked onto the register tool); and the add-your-own + RPGF
// invitation with EXACTLY ONE link to the register page.
// The page is not split — no /clauses/authoring route exists. Public/private
// data disposition belongs to /data, not here.
export const metadata: Metadata = withOg({
    title: "Clauses — Figaro",
    description:
        "Figaro is a protocol on which strangers organize work and trade with no one above them, and the terms they sign are built from clauses. A clause is what it is in a paper contract — one reusable term of an agreement — made verifiable: its spec public and hash-anchored on-chain. The requirements for writing one, and the live registry count.",
});

export default function Clauses() {
    return (
        <>
            <MarketingHero
                title="A contract clause, made verifiable."
                lead={
                    <>
                        Figaro is a decentralized, permissionless protocol on which people, businesses, machines and software agents who do not know each other organize work and trade among themselves, with no one above them. Three things do the work someone in the middle does today, and none does it alone: the terms each party signs before the work, one closing that pays every seller at once, and a bond each party locks. Clauses are the first. A clause here is what a clause is in a paper contract: one reusable term a trade is built from &mdash; how a dispute escalates, how emissions get reported, how a delivery address is handled. Contrary to paper clauses, a Figaro clause is verifiable: its spec is a public document, identified by a hash over its own content and anchored on-chain, so what a trade&apos;s terms say can be checked, not asserted. A clause can include <Link href="/attestations" className="underline">attestations</Link> &mdash; evidence filed while the trade runs &mdash; but a clause is not an attestation.
                    </>
                }
            />

            <MarketingSection title="In plain words.">
                <p className="text-sm text-ink-body leading-relaxed">
                    Somebody writes a term once and publishes it; anyone whose agreement needs that term composes it in without writing it again, and nobody asks permission either way. A clause is data, not code &mdash; the terms of an agreement, written down so that a person and a program read the same document. What follows below gets technical &mdash; the requirements for writing one, exactly which part of a spec reaches which hash, what registering costs and what it permanently commits you to.
                </p>
            </MarketingSection>

            <MarketingSection title="Writing a clause.">
                <ul className="space-y-3 text-sm text-ink-body leading-relaxed list-disc pl-5">
                    <li>One JSON document: <code>clauseId</code>, <code>version</code>, <code>title</code>, <code>description</code>, and the <code>fields</code> the clause carries.</li>
                    <li>It passes the public well-formedness check &mdash; <code>parseClauseSpec</code> from <code>@figaro-protocol/sdk/clauses</code>, the same validator the registration form runs.</li>
                    <li>It is registered in the list of keys (<code>KeyRegistry</code>), under the clause kind &mdash; permissionless and first-write-wins &mdash; on the stake terms every registry here shares (<Link href="/terms/faq#builders-registries" className="underline">what the stake does, and what withdrawing it leaves behind</Link>). What is specific to a clause binding: it is permanent per clause key, the hash of the spec without its <code>block</code>, so withdrawing moves the stake and the listing but never the clause &mdash; orders already committed against it still resolve.</li>
                    <li>Nothing else, ever: a registered clause is immediately usable in agreements and resolvable.</li>
                </ul>
            </MarketingSection>

            <MarketingSection title="Registered clauses.">
                <p className="text-sm text-ink-body leading-relaxed mb-6">
                    Every clause declares the article it belongs to, and the registry explorer sorts and facets whatever is registered by that declaration rather than by any list kept here. Today the reference set runs through logistics, coordination and attestations, consent and credentials, data and emissions, to dispute resolution and the denomination. No single clause is mandatory: a designer composes each one or leaves it out, and an agreement composes at least one. The process&apos;s shape, which seller follows which, is no clause: in an agreement built from a design it is the agreement&apos;s own topology leaf, committed at signing under the <code>checkoutHash</code> that anyone can prove inclusion of on chain, and no attestation can name it.
                 Every registered clause has its own URL: <code>/registries#clause-&lt;clauseKey&gt;</code> lands on its row and opens the document as stored, with the anchored hash beside it.</p>
                <RegistryCountLink family="clauses" />
            </MarketingSection>

            <MarketingSection title="What the hash covers." sectionId="what-the-hash-covers">
                <p className="text-sm text-ink-body leading-relaxed mb-4">
                    <strong>The shape has a name: the agreement is a <a href="https://iang.org/papers/ricardian_contract.html" target="_blank" rel="noopener noreferrer" className="underline">Ricardian contract</a></strong> &mdash; Grigg&apos;s single document that people read, programs parse, and a hash over its own content identifies. Both parties sign the agreement, and the commitment&apos;s <code>checkoutHash</code>, the root over its clauses, identifies it. A clause spec is one clause of that document, written for people and for software alike. Its <code>title</code> and <code>description</code> are the part people read, and its <code>fields</code> and <code>stages</code> the part programs parse. The clause key the list of keys registers under the clause kind, the hash of the spec without its <code>block</code>, is the identity and the integrity anchor of both. The <code>block</code> is presentation, outside that hash. De Filippi and Wright&apos;s chapter on smart contracts as legal contracts reaches the same hybrid from the law&apos;s side: a document people read, bound to code, with the code construed by contract law&apos;s own principles when the two are read together. What Figaro does not take from that lineage is the issuer and the legal backstop &mdash; a clause&apos;s designer is not a party to the trades that use it, and what makes those trades hold is the bonding equilibrium rather than anything the document says; clause design as a discipline is treated on <Link href="/composition" className="underline">Composition</Link>.
                </p>
                <p className="text-sm text-ink-body leading-relaxed mb-4">
                    Five different hashes are computed over what you write, and mixing them up is the single most expensive authoring mistake &mdash; registration is permanent and first-write-wins. The <strong>clause key</strong> is the hash of the spec without its <code>block</code>, and it is the registry key. The <strong>clause leaf</strong> is one clause&apos;s place in one agreement: the hash of its clause key with the hash of its data, and an order&apos;s leaves are what its <code>checkoutHash</code> is built over. The <strong><code>agreementHash</code></strong> is what a registered agreement is &mdash; clauses composed once for one order, with the designer&apos;s fills, for any process design to reuse. The <strong><code>checkoutHash</code></strong> is what a buyer and a seller actually sign, and the <strong><code>processDesignHash</code></strong> is what a designer&apos;s process design is: a merkle root over the registered agreements it holds. Each of the five, with the SDK function that computes it, is in the <a href="/docs/protocol/clauses/#the-five-hashes-and-exactly-what-each-covers" className="underline">builder documentation</a>. Here is exactly which part of your spec reaches which. The <code>block</code> itself is never hashed. Its rows are true of the reference tooling only: they say which values that tooling puts into each hash, and another frontend may collect them differently:
                </p>
                <div className="overflow-x-auto -mx-6 px-6">
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="border-b border-default text-left font-semibold text-ink-heading">
                                <th scope="col" className="py-2 pr-4">What you write</th>
                                <th scope="col" className="py-2 pr-4">Reaches</th>
                                <th scope="col" className="py-2">What it does</th>
                            </tr>
                        </thead>
                        <tbody className="[&>tr]:border-b [&>tr]:border-default align-top">
                            <tr>
                                <td className="py-2 pr-4">the <strong>spec without its <code>block</code></strong> &mdash; <code>clauseId</code>, <code>version</code>, <code>title</code>, <code>description</code>, <code>fields</code>, <code>stages</code></td>
                                <td className="py-2 pr-4">the <strong>clause key</strong></td>
                                <td className="py-2">The on-chain key, <code>computeClauseKey(spec)</code>: <code>keccak256</code> over the canonical bytes of the spec without its top-level <code>block</code>. The list of keys registers it under the clause kind, first-write-wins and permanently.<code>clauseId</code> and <code>version</code> are words a reader sees inside the document; they reach the key only as bytes, like every other field, so two specs with one name are two clauses. The <code>block</code> is outside the key: change a label and the clause keeps its key. Whoever registers a key first chooses the <code>block</code> readers load from its one <code>contentURI</code>: it can mislabel the clause, for example with the article <code>attestations</code>, and it cannot change the key.</td>
                            </tr>
                            <tr>
                                <td className="py-2 pr-4"><code>emptyAnchor: true</code>, at the top level of the spec</td>
                                <td className="py-2 pr-4">the <strong>clause key</strong> + <strong><code>checkoutHash</code></strong></td>
                                <td className="py-2">Makes the clause a process log: the parties sign the <em>empty anchor</em> <code>{"{}"}</code> for it, and its content arrives in attestations while the process is open. The SDK&apos;s sign gate accepts <code>{"{}"}</code> for such a clause and refuses any other content; no contract reads it. The attribute sits outside <code>block</code>, so it is part of the clause key. A spec that declares it carries no field <code>default</code>.</td>
                            </tr>
                            <tr>
                                <td className="py-2 pr-4"><code>block.design.scope: &quot;process&quot;</code></td>
                                <td className="py-2 pr-4"><strong><code>processDesignHash</code></strong> + <strong><code>checkoutHash</code></strong></td>
                                <td className="py-2">Marks a term of the composition itself (a denomination pin, a dispute forum): composed <em>once</em> for the whole design, then folded into <em>every</em> agreement at checkout, so every party signs it. Composing it on a single order is a build error, not a silent no-op.</td>
                            </tr>
                            <tr>
                                <td className="py-2 pr-4"><code>block.design.fills</code></td>
                                <td className="py-2 pr-4"><strong><code>agreementHash</code></strong></td>
                                <td className="py-2">Names the fields whose <em>design-time</em> values survive into the registered agreement &mdash; the tailoring. Name nothing here and the agreement carries <code>{"{}"}</code> for your clause: the fields become transaction particulars, filled at checkout.</td>
                            </tr>
                            <tr>
                                <td className="py-2 pr-4"><code>block.checkout.catalogueFills</code> · <code>block.checkout.catalogueMeasures</code> · <code>block.checkout.profileFills</code></td>
                                <td className="py-2 pr-4"><strong><code>checkoutHash</code></strong></td>
                                <td className="py-2">Names which of your fields the seller&apos;s catalog (per-item values, and measures such as mass summed over the order&apos;s lines) and profile (master data) folds write onto the leaf at checkout. A field not named here is never folded &mdash; it stays empty unless a party types it.</td>
                            </tr>
                            <tr>
                                <td className="py-2 pr-4">a field&apos;s <code>default</code></td>
                                <td className="py-2 pr-4"><strong><code>checkoutHash</code></strong></td>
                                <td className="py-2"><strong>Typed as composition metadata; it is not inert.</strong> When the composing input omits the field, the spec&apos;s own <code>default</code> fills it &mdash; and that value lands in the signed clause, changing the merkle leaf and therefore the hash both parties sign. Declare a default only when you would be content for a party to sign it having never seen it.</td>
                            </tr>
                            <tr>
                                <td className="py-2 pr-4">everything else in <code>block</code> &mdash; <code>label</code>, <code>nestsUnder</code>, the <code>runtime</code> section</td>
                                <td className="py-2 pr-4"><strong>no hash</strong></td>
                                <td className="py-2">Genuine presentation. It reaches no key and no hash, and never changes what a process design or an agreement contains.</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <p className="text-sm text-ink-body leading-relaxed mt-5">
                    You do not have to take this on trust &mdash; every row is a pure function you can call. <code>parseProjectionHints(spec)</code> returns exactly the six hints in your <code>block</code> that the reference tooling collects the data by; <code>buildOrderAgreement</code> shows you the clause a party would sign; <code>computeClauseKey</code> is the registry key. All from <code>@figaro-protocol/sdk</code>, no chain needed:
                </p>
                <pre className="text-xs font-mono text-ink-body bg-paper border border-default rounded-section p-4 overflow-x-auto mt-3"><code>{`import { parseProjectionHints, buildOrderAgreement,
         computeClauseKey, anchorClauseSpec } from "@figaro-protocol/sdk";

parseProjectionHints(spec);
// → { article, scope, designFills, catalogueFills, profileFills,
//     catalogueMeasures }
//   — the six. Everything else in \`block\` is not returned.

const clauseKey = computeClauseKey(spec);
// → the key the list of keys registers under the clause kind: keccak256 over the canonical JSON
//   (sorted keys, no whitespace) of the spec without its \`block\`.

const verified = anchorClauseSpec(fetchedBytes, clauseKey) !== null;
// → a reader checks a fetched spec by parsing it, dropping \`block\`
//   and hashing the rest; true means it is the clause the key names.

const view = { ...spec, clauseKey };
const specs = { get: () => view, list: () => [view] };
buildOrderAgreement(buyer, seller, { [clauseKey]: {} }, specs);
// → { agreement, checkoutHash } — inspect agreement.clauses[0].data
//   to see which \`default\`s got filled in before signing.`}</code></pre>
                <p className="text-sm text-ink-body leading-relaxed mt-5">
                    <strong>One attribute changes what a party commits: <code>emptyAnchor</code>.</strong> A spec that declares <code>emptyAnchor: true</code> at its top level signs the empty anchor, as the row above says. The group a clause files under, <code>block.design.article</code>, is free text and changes nothing a party signs: <code>&quot;attestations&quot;</code> only tells this frontend to present the clause as a process log. So a clause filed under &ldquo;attestations&rdquo; without <code>emptyAnchor</code> signs its fields like any clause. The SDK exports one check, <code>warnProcessLogFillsTrap</code>, that flags a spec which declares <code>emptyAnchor</code> and also declares fills: the fills would turn the anchor into content, and the sign gate would refuse the order. Registration is <strong>permanent and first-write-wins</strong>, and <code>emptyAnchor</code> is part of the clause key, so decide it before you register. This is the first entry on <Link href="/pitfalls" className="underline">Sharp edges</Link>, which indexes the rest of the silent ones &mdash; the traps that bite at commit, at resolve, and when you read resolved state back.
                </p>
                <h3 className="text-heading-h3 text-ink-heading mt-10 mb-4">
                    One spec. Two enforcement layers. In lockstep.
                </h3>
                <p className="text-sm text-ink-body leading-relaxed mb-6">
                    Every registered clause is enforced at two layers. A new clause is not &ldquo;done&rdquo; until both layers ship together:
                </p>
                <ul className="space-y-4 text-sm text-ink-body leading-relaxed">
                    <li className="flex gap-4">
                        <span className="font-mono text-xs text-ink-muted mt-1 w-24 shrink-0 uppercase">Off-chain</span>
                        <span><strong>Validation (TypeScript).</strong> The SDK&apos;s <code>parseClauseSpec</code> and <code>validateContent</code> check that off-chain content conforms to the spec before anyone signs it. The format they check against is written down as a JSON Schema with domain types (hex bytes, addresses, ISO datetimes, enums) &mdash; it ships inside the package you install, at <code>src/clauses/clause-spec.schema.json</code>, and is readable without installing anything <a href="https://github.com/figaro-protocol/Figaro/blob/main/sdk/src/clauses/clause-spec.schema.json" target="_blank" rel="noopener noreferrer" className="underline">in the public repo</a>. The schema is <strong>open by design</strong> &mdash; unknown fields are tolerated and ignored, so the format itself is never gatekept: extend the shape with fields the protocol has never seen and it grows by versioning, the same way clauses register without permission. This off-chain check gates every signature.</span>
                    </li>
                    <li className="flex gap-4">
                        <span className="font-mono text-xs text-ink-muted mt-1 w-24 shrink-0 uppercase">On-chain</span>
                        <span><strong>Registration + merkle binding.</strong> The list of keys (<code>KeyRegistry</code>) registers the clause key, under the clause kind, and its spec locator (first-write-wins, immutable); the attestation coordinator binds every attestation to the signed <code>checkoutHash</code> by merkle inclusion proof and content-hashes the evidence. On this direct attestation path the chain validates <em>no</em> content shape, so a never-seen clause is attestable the moment it is registered. The batched, proof-based resolution path binds the same hashes and validates no content shape either.</span>
                    </li>
                </ul>
                <p className="mt-6 text-sm text-ink-body leading-relaxed">
                    Off-chain well-formedness gates every signature. The batched, proof-based resolution path binds hashes as the coordinator does: one generic SP1 program proves each attestation&apos;s signer, its open order and its leaf&apos;s inclusion under the signed <code>checkoutHash</code>, and reads no clause. Its verification key covers the Core&apos;s rules, not a clause list, so a never-seen clause resolves through the proven path with zero code changes. There are no per-clause validator contracts, by design &mdash; a clause is data, not code. (A local development run sits behind a mock verifier. A deployment pins one SP1 verifier contract, never a gateway, and the program&apos;s key, both fixed at deploy.)
                </p>
                <p className="text-sm text-ink-muted leading-relaxed mt-4">
                    The process design&apos;s side of the same question &mdash; what enters its hash, and what is excluded from it &mdash; is on <Link href="/processes" className="underline">Process designs</Link>.
                </p>
            </MarketingSection>

            <MarketingSection title="Add your own." bottomPad="wide">
                <p className="text-sm text-ink-body leading-relaxed">
                    Anyone who meets those requirements can register a clause. No permission, no gatekeeper. A registered clause earns nothing from the designer rewards, which go to the designers of the process designs that resolved processes run from; see <Link href="/rpgf" className="underline">Designer Rewards</Link>.
                </p>
                <CtaLink href="/clauses/register" className="mt-5" data-testid="cta-register-clause">
                    Register a clause
                </CtaLink>
            </MarketingSection>

        </>
    );
}
