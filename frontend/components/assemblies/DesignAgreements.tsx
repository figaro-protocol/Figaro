"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import Link from "@/components/shared/Link";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { SearchParamsBoundary, processIdParam, slugParam } from "@/components/shared/QueryParamPage";
import { usePublishedAssemblies } from "@/lib/registries/useProcessRegistry";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { composesForumUrl } from "@/lib/shared/clauseSpecSource";
import { isRecourseClause } from "@/lib/semantic/processRecourse";
import { PENDING, applyUntilCleanup, type NetworkRead } from "@/lib/shared/networkRead";
import { matchDesignSlug, readRegisteredDesign, type RegisteredDesign } from "@/lib/checkout/registeredDesign";
import {
    projectDesignTerms,
    type AgreementTerms,
    type ArticleTerms,
    type ClauseTerms,
    type DesignTerms,
    type FieldFiller,
    type TermField,
} from "@/lib/checkout/designTerms";

/**
 * DesignAgreements — one registered process design's agreements, read as
 * terms, with no wallet (`/communities/agreements?hash=0x…`, or `?slug=`).
 *
 * The design is named by its key, the process design's hash (`?hash=`), and
 * read by kind and key from the list of keys (`readRegisteredDesign`). A slug
 * is a convenience: it resolves to a key only when one registered key carries
 * it (`matchDesignSlug`), and the page shows no design when two do.
 *
 * At the top, before any read, the page answers two questions from the Core's
 * code (`ClosingAnswers`). Below them everything is read from the network as
 * the page opens: the design and its agreements from the list of keys and
 * their pins, each clause's spec from the list of keys under the clause kind
 * (`useClauseSpecs`), and the terms from those alone (`projectDesignTerms`),
 * values only as the public form keeps them. Where the design's terms name a
 * forum, the page says so beside the answers (`DesignForum`), found by the
 * article each clause's spec declares (`isRecourseClause`), never by a
 * clause's name or a field's name. Only a read in flight shows a
 * loading line; a read that failed says the network could not be read.
 */

const FILLED_BY: Record<FieldFiller, string> = {
    designer: "Set by the designer, the same in every order",
    catalog: "From the catalog of the seller who binds this process design",
    profile: "From the profile of the seller who binds this process design",
    checkout: "Computed at checkout",
    buyer: "Left to the buyer",
};

const LINK = "text-ink-heading font-medium hover:underline";

function Line({ children, testId }: { children: ReactNode; testId?: string }) {
    return (
        <MarketingSection sectionId="agreements">
            <p className="text-base text-ink-body leading-relaxed" data-testid={testId}>{children}</p>
        </MarketingSection>
    );
}

function Unread({ what }: { what: string }) {
    return (
        <MarketingSection sectionId="agreements">
            <NetworkReadFailedNotice what={what} testId="design-unread" />
        </MarketingSection>
    );
}

/**
 * The two answers a reader looks for before anything else, the same for every
 * process, each sentence held by `src/core/kernel/FigaroCore.sol`:
 *
 * - Only the buyer closes, with one call: `resolveProcess` reverts
 *   `NotProcessBuyer` unless the caller is the process's buyer.
 * - With every commitment of the process: it reverts `IncompleteOrderList`
 *   unless it is handed as many commitments as the process has open orders,
 *   and `OrderNotCommitted` for one that is not open.
 * - Every seller paid, every bond refunded, at once: the one call transfers
 *   each seller `2 × runningTotal + payment` and the buyer `payment` for each
 *   order (the buyer's bond is twice the payment, so the payment comes out of
 *   it), and reverts whole if one transfer fails. It reads the commitments
 *   and the order statuses and no attestation, so closing is the buyer's
 *   own judgment.
 * - What stays locked: `commit` pulls twice the payment from the buyer and
 *   twice the running total from the seller.
 * - If the buyer never closes, every bond stays locked, the buyer's own
 *   included: `commit` and `resolveProcess` are the Core's only functions
 *   that move tokens, and the second takes only the buyer's call.
 * - No clock releases a bond: the Core's one check of the time is
 *   `commitDeadline` in `commit`, which refuses an unsent commitment.
 * - A forum rules on the persons: no function of the Core takes a forum's
 *   call, so a court or an arbitration forum rules on the parties while the
 *   process stays open, and only the buyer's own call closes it.
 */
function ClosingAnswers() {
    return (
        <MarketingSection title="Before you sign: closing, and not closing." sectionId="closing">
            <h3 className="text-heading-h3 text-ink-heading mb-2">What closing asks of the buyer.</h3>
            <p className="text-base text-ink-body leading-relaxed mb-2" data-testid="design-close-buyer">
                Only the buyer can close the process, with one call to the smart contract, and no one can close it in the buyer&apos;s place. The call hands over every commitment of the process at once; a close that leaves one out is refused.
            </p>
            <p className="text-base text-ink-body leading-relaxed mb-6" data-testid="design-close-all">
                In that one transaction every seller is paid and every bond is refunded, the buyer&apos;s own included. Each payment comes out of the buyer&apos;s bond. Closing is the buyer&apos;s own judgment that the work is done: the smart contract reads no report before it pays.
            </p>
            <h3 className="text-heading-h3 text-ink-heading mb-2">What if the buyer never closes.</h3>
            <p className="text-base text-ink-body leading-relaxed mb-2" data-testid="design-no-clock">
                Then no one is paid, and every bond stays locked, the buyer&apos;s own included: the buyer&apos;s is twice its payment, and each seller&apos;s twice the running total through its order. No clock runs out and releases a bond, and no other call moves one.
            </p>
            <p className="text-base text-ink-body leading-relaxed mb-4" data-testid="design-forum">
                A court or an arbitration forum can still rule on the parties while the process stays open. It rules on persons: it cannot close the process or move a bond.
            </p>
            <p className="text-sm">
                <Link href="/agents/worked-example" className={LINK}>More on a buyer who never closes</Link>
            </p>
        </MarketingSection>
    );
}

/** Every clause of the design's terms whose spec declares the
 *  dispute-resolution article, once each, in the order the page shows them. */
function forumClauses(terms: DesignTerms): ClauseTerms[] {
    const all = [...terms.processTerms, ...terms.agreements.flatMap((a) => a.articles)].flatMap((g) => g.clauses);
    const seen = new Set<string>();
    return all.filter((c) => {
        const key = c.clauseKey.toLowerCase();
        if (!isRecourseClause(c.clauseKey) || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/** The forum this design's terms name, read from the specs the page fetched.
 *  "Names none" is said only when every clause of the design was read. */
function DesignForum({ terms }: { terms: DesignTerms }) {
    const forums = forumClauses(terms);
    if (forums.length === 0 && terms.incomplete) return null;
    return (
        <MarketingSection sectionId="forum">
            {forums.length === 0 ? (
                <p className="text-base text-ink-body leading-relaxed" data-testid="design-forum-none">
                    No term of this process design names a forum.
                </p>
            ) : (
                <p className="text-base text-ink-body leading-relaxed" data-testid="design-forum-named">
                    The terms of this process design name the forum:{" "}
                    {forums.map((c, i) => {
                        const url = composesForumUrl(c.clauseKey);
                        return (
                            <span key={c.clauseKey}>
                                {i > 0 && ", "}
                                <span className="text-ink-heading font-medium">{c.title}</span>
                                {url && (
                                    <>
                                        {" ("}
                                        <a href={url} target="_blank" rel="noopener noreferrer" className={LINK}>its own site</a>
                                        {")"}
                                    </>
                                )}
                            </span>
                        );
                    })}
                    . Its terms are below.
                </p>
            )}
        </MarketingSection>
    );
}

function FieldRow({ field, withheld }: { field: TermField; withheld: boolean }) {
    const value = field.filledBy !== "designer" ? ""
        : field.designerValue ? `: ${field.designerValue.join(", ")}`
        : withheld ? "" : ", and this design leaves it empty";
    return (
        <li className="py-2" data-testid="design-field" data-filled-by={field.filledBy}>
            <span className="text-ink-heading font-medium">{field.label}</span>
            {field.description && <span className="text-ink-body">: {field.description}</span>}
            <span className="block text-sm text-ink-muted">
                {FILLED_BY[field.filledBy]}
                {value}.
                {field.private && " Private: once filled, only its fingerprint is published."}
            </span>
        </li>
    );
}

function ClauseBlock({ clause }: { clause: ClauseTerms }) {
    return (
        <div className="mb-6" data-testid="design-clause">
            <h4 className="text-base text-ink-heading font-semibold mb-1" data-testid="design-clause-title">{clause.title}</h4>
            {clause.description && <p className="text-sm text-ink-body leading-relaxed mb-2">{clause.description}</p>}
            {clause.withheld && (
                <p className="text-sm text-ink-body mb-2" data-testid="design-clause-withheld">
                    This clause is private. Its content is withheld from every public place, and only its fingerprint is published.
                </p>
            )}
            {clause.commitsNoContent ? (
                <p className="text-sm text-ink-body">
                    The parties sign no content for this clause when the process starts: what it holds is attested while the process is open.
                </p>
            ) : clause.fields.length > 0 ? (
                <ul className="[&>li]:border-b [&>li]:border-default text-base">
                    {clause.fields.map((f) => <FieldRow key={f.name} field={f} withheld={clause.withheld} />)}
                </ul>
            ) : null}
            {clause.stages.map((s) => (
                <p key={s.stage} className="text-sm text-ink-body mt-2" data-testid="design-stage">
                    Attested while the process is open, at stage {s.stage}:{" "}
                    {s.fields.map((f) => (f.private ? `${f.label} (private: only its fingerprint is published)` : f.label)).join(", ")}.
                </p>
            ))}
        </div>
    );
}

function Articles({ articles }: { articles: ArticleTerms[] }) {
    return (
        <>
            {articles.map((group) => (
                <div key={group.article} className="mb-4">
                    {group.article && <h3 className="text-heading-h3 text-ink-heading mb-3">{group.article}</h3>}
                    {group.clauses.map((c) => <ClauseBlock key={c.clauseKey} clause={c} />)}
                </div>
            ))}
        </>
    );
}

function agreementTitle(a: AgreementTerms): string {
    return a.name ? `Agreement ${a.position}: ${a.name}.` : `Agreement ${a.position}.`;
}

function AgreementTermsBlock({ agreement }: { agreement: AgreementTerms }) {
    const follows = agreement.follows.map((p) => `agreement ${p}`).join(" and ");
    return (
        <div data-testid="design-agreement">
            <MarketingSection title={agreementTitle(agreement)} sectionId={agreement.id}>
                {agreement.summary && <p className="text-base text-ink-body leading-relaxed mb-3">{agreement.summary}</p>}
                <p className="text-sm text-ink-muted mb-5">
                    {follows ? `It follows ${follows}.` : "It follows no other agreement."}
                </p>
                <Articles articles={agreement.articles} />
            </MarketingSection>
        </div>
    );
}

function DesignTermsBody({ design }: { design: RegisteredDesign & { hydrated: NonNullable<RegisteredDesign["hydrated"]> } }) {
    const specs = useClauseSpecs();
    const hydrated = design.hydrated;
    if (specs.readFailed) return <Unread what="the clauses of this process design" />;
    // The list of keys answered with no clause to read: nothing is shown.
    if (specs.failed) return null;
    // Read on every render: `useClauseSpecs` re-renders this as each spec
    // lands in the cache the projection reads.
    if (!specs.loaded) return <Line>Reading the clauses…</Line>;
    const terms = projectDesignTerms(hydrated);
    const faq = hydrated.assembly.faq ?? [];
    const name = hydrated.assembly.name;
    return (
        <>
            <DesignForum terms={terms} />

            <MarketingSection title={name ? `${name}: its agreements.` : "Its agreements."} sectionId="design">
                <p className="text-base text-ink-body leading-relaxed mb-4">
                    These are the agreements this process design composes, in its own order, each clause by its article, read from the network as this page opens. For each field they say who fills it, and what the design leaves to the buyer. No seller is bound here, so a field a seller fills is named, never given a value.
                </p>
                {design.stakeWithdrawn && (
                    <p className="text-sm text-ink-muted mb-4" data-testid="design-withdrawn">
                        Its designer withdrew the stake of this registration. The entry stays in the list of keys, and the lists of published process designs no longer show it.
                    </p>
                )}
                {terms.incomplete && (
                    <p className="text-sm text-ink-muted mb-4" data-testid="design-incomplete">
                        The network could not be read in full: a part of this process design that could not be read is left out.
                    </p>
                )}
                <p className="text-sm">
                    <Link href="/communities" className={LINK}>Every process design</Link>
                </p>
            </MarketingSection>

            {terms.processTerms.length > 0 && (
                <MarketingSection title="Terms of the whole process design." sectionId="process-terms">
                    <p className="text-base text-ink-body leading-relaxed mb-5">
                        These terms are folded into every agreement below, so every party signs them.
                    </p>
                    <Articles articles={terms.processTerms} />
                </MarketingSection>
            )}

            {terms.agreements.map((a) => <AgreementTermsBlock key={a.id} agreement={a} />)}

            {faq.length > 0 && (
                <MarketingSection title={"The designer's answers."} sectionId="faq">
                    <p className="text-sm text-ink-muted mb-4">In the designer&apos;s own words, from the process design&apos;s document.</p>
                    <dl className="space-y-4">
                        {faq.map((entry, i) => (
                            <div key={i}>
                                <dt className="text-base text-ink-heading font-medium">{entry.question}</dt>
                                <dd className="text-base text-ink-body leading-relaxed">{entry.answer}</dd>
                            </div>
                        ))}
                    </dl>
                </MarketingSection>
            )}
        </>
    );
}

/** The process design under one key, read once as the page opens. */
function useRegisteredDesign(processDesignHash: `0x${string}`): NetworkRead<RegisteredDesign> {
    const [read, setRead] = useState<{ key: string; read: NetworkRead<RegisteredDesign> } | null>(null);
    useEffect(
        () => applyUntilCleanup(readRegisteredDesign(processDesignHash), (r) => setRead({ key: processDesignHash, read: r })),
        [processDesignHash],
    );
    return read && read.key === processDesignHash ? read.read : PENDING;
}

function DesignByKey({ processDesignHash }: { processDesignHash: `0x${string}` }) {
    const read = useRegisteredDesign(processDesignHash);
    if (read.status === "pending") return <Line>Reading the list of keys…</Line>;
    if (read.status === "failed") return <Unread what="this process design" />;
    if (read.status === "absent") {
        return <Line testId="design-none">No process design is registered under this key.</Line>;
    }
    const design = read.value;
    if (!design.hydrated) {
        // Registered, and its document, or one of its agreements, could not
        // be read or is not the one its key names: never "not registered".
        return (
            <Line testId="design-doc-unread">
                A process design is registered under this key, but its document could not be read from the network, so nothing of it is shown here.
            </Line>
        );
    }
    return <DesignTermsBody design={{ ...design, hydrated: design.hydrated }} />;
}

function DesignBySlug({ slug }: { slug: string }) {
    // Every registration, withdrawn stakes included, so that a slug two keys
    // share is never read as naming one of them.
    const { read } = usePublishedAssemblies(undefined, { includeWithdrawn: true });
    if (read.status === "pending") return <Line>Reading the list of keys…</Line>;
    if (read.status === "failed") return <Unread what="this process design" />;
    if (read.status === "absent") return null;
    const match = matchDesignSlug(read.value, slug);
    if (match.kind === "none") return <Line testId="design-none">No process design is registered under this address.</Line>;
    if (match.kind === "many") {
        return (
            <Line testId="design-slug-many">
                More than one registered process design begins with this address, so none is shown. Open the one you mean by its full key.
            </Line>
        );
    }
    return <DesignByKey processDesignHash={match.processDesignHash} />;
}

function DesignAgreementsRecord() {
    const params = useSearchParams();
    const hash = params.get("hash");
    const slug = params.get("slug");
    const subject = hash !== null && processIdParam(hash)
        ? <DesignByKey processDesignHash={hash} />
        : slug !== null && slugParam(slug) ? <DesignBySlug slug={slug} /> : null;
    if (!subject) {
        return (
            <div className="container mx-auto px-6 py-12">
                <p className="text-sm text-ink-muted" data-testid="query-param-none">
                    This page shows the agreements of one process design, and its address names none: add <code>?hash=…</code> to it, or pick a process on{" "}
                    <a href="/communities" className="text-ink-heading underline hover:text-ink-body">the communities page</a>.
                </p>
            </div>
        );
    }
    return (
        <>
            <ClosingAnswers />
            {subject}
        </>
    );
}

export function DesignAgreements() {
    return (
        <SearchParamsBoundary>
            <DesignAgreementsRecord />
        </SearchParamsBoundary>
    );
}
