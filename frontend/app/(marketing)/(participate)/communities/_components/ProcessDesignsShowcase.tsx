"use client";

import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import Link from "@/components/shared/Link";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { CtaLink } from "@/components/marketing/CtaLink";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { ProcessDesignShapeLine } from "@/components/process-designs/ProcessDesignShapeLine";
import { ProcessDesignImageView } from "@/components/process-designs/ProcessDesignImageView";
import { useProcessDesignChoices, type ProcessDesignChoice } from "@/lib/registries/processDesignChoices";
import { useRegisteredMembers } from "@/lib/registries/useRegisteredMembers";
import { listingProcessDesignSlugs, profileToListing, sellerPageHref } from "@/lib/registries/memberListing";
import { designerViewHref } from "@/lib/shared/designerViewHref";
import { matchDesignSlug } from "@/lib/checkout/registeredDesign";
import { hexEqual } from "@/lib/shared/evm";
import { FaqList } from "@/components/process-designs/FaqList";
import { PROSE_LINK } from "@/components/shared/proseLink";

/**
 * The users' showcase: every process design a designer has published, read from
 * the list of keys (KeyRegistry, the process design kind) → IPFS as the page
 * opens, and for each the members bound to
 * it, read from the MembersRegistry → their pinned profiles. Nothing here is a
 * list the site knows; a process design published tomorrow appears tomorrow. With
 * `?slug=` the page is that one process design: its designer's words, its own
 * questions, and who to order from.
 */
type Seller = { address: `0x${string}`; name: string };

/** This page as one process design's: `/communities?slug=`. */
const processPageHref = (slug: string): string => `/communities?slug=${encodeURIComponent(slug)}`;
/** The page of a design's agreements, by the design's hash. */
const agreementsPageHref = (processDesignHash: string): string => `/communities/agreements?hash=${processDesignHash}`;

/** Who is bound to each process design, or null while that is not known: the
 *  members read is not present, or a live member's profile is still unread
 *  (an unread profile may bind it — "no seller" would be a guess). */
interface SellersByProcessDesign {
    bySlug: Map<string, Seller[]>;
    /** Every live member's profile is read: a zero count is the network's. */
    complete: boolean;
}

function useSellersByProcessDesign(): SellersByProcessDesign | null {
    const { read } = useRegisteredMembers();
    return useMemo(() => {
        if (read.status !== "present") return null;
        const bySlug = new Map<string, Seller[]>();
        let complete = true;
        for (const row of read.value) {
            if (row.stakeWithdrawn) continue;
            if (!row.profile) {
                complete = false;
                continue;
            }
            const listing = profileToListing(row.profile, row.address);
            for (const slug of listingProcessDesignSlugs(listing)) {
                const sellers = bySlug.get(slug) ?? [];
                sellers.push({ address: row.address, name: listing.name });
                bySlug.set(slug, sellers);
            }
        }
        return { bySlug, complete };
    }, [read]);
}

/** The sellers line, only where the count is known: a positive count from
 *  any read profile, a zero only once every live profile is read. */
function sellersLine(sellers: SellersByProcessDesign | null, slug: string): string | null {
    const n = sellers?.bySlug.get(slug)?.length ?? 0;
    if (n === 1) return "One seller offers it.";
    if (n > 1) return `${n} sellers offer it.`;
    return sellers?.complete ? "No seller is bound to it yet." : null;
}

/** One card per published process design: the designer's name and summary from its
 *  document, its shape, who offers it, and the one button — that process design's own
 *  questions. A process design whose designer wrote none says so in the muted color;
 *  nothing is ordered from a process design, so no other button. */
function ProcessDesignCard({ choice, sellers }: { choice: ProcessDesignChoice; sellers: SellersByProcessDesign | null }) {
    const faqCount = choice.hydratedProcessDesign?.processDesign.faq?.length ?? 0;
    const line = sellersLine(sellers, choice.slug);
    return (
        <li className="flex flex-col" data-testid="showcase-process-design">
            <ProcessDesignImageView choice={choice} className="w-full h-40 rounded object-cover mb-3" />
            <h3 className="text-heading-h3 text-ink-heading mb-1">
                <Link href={processPageHref(choice.slug)} className="hover:underline">
                    {choice.name}
                </Link>
            </h3>
            {choice.summary && <p className="text-base text-ink-body leading-relaxed mb-2">{choice.summary}</p>}
            <ProcessDesignShapeLine choice={choice} className="text-xs" />
            <p className="text-sm text-ink-muted mt-2 grow">{line}</p>
            <p className="text-sm mt-2">
                <Link href={agreementsPageHref(choice.processDesignHash)} className={PROSE_LINK}>
                    Read the agreements
                </Link>
            </p>
            <div className="mt-4">
                {faqCount > 0 ? (
                    <CtaLink href={`${processPageHref(choice.slug)}#faq`}>FAQ</CtaLink>
                ) : choice.state !== "loaded" ? null : (
                    <span className="inline-flex min-w-[200px] justify-center items-center px-9 py-sm text-sm text-ink-muted rounded-tile border border-default" data-testid="showcase-no-faq">
                        No FAQ yet
                    </span>
                )}
            </div>
        </li>
    );
}

function ProcessDesignDetail({ choice, sellers }: { choice: ProcessDesignChoice; sellers: SellersByProcessDesign | null }) {
    const processDesign = choice.hydratedProcessDesign?.processDesign ?? null;
    const bound = sellers?.bySlug.get(choice.slug) ?? [];
    return (
        <>
            <MarketingSection title={`${choice.name}.`} sectionId="process-design">
                {choice.summary && <p className="text-base text-ink-body leading-relaxed mb-5">{choice.summary}</p>}
                {processDesign?.description && <p className="text-base text-ink-body leading-relaxed mb-5">{processDesign.description}</p>}
                <ProcessDesignShapeLine choice={choice} className="text-sm" />
                <p className="text-sm mt-4">
                    <Link href="/communities" className={PROSE_LINK}>
                        Every process
                    </Link>
                    {" · "}
                    <Link href={agreementsPageHref(choice.processDesignHash)} className={PROSE_LINK}>
                        Read the agreements
                    </Link>
                    {" · "}
                    <Link href={designerViewHref(choice.slug)} className={PROSE_LINK}>
                        The design, for builders
                    </Link>
                </p>
            </MarketingSection>

            <MarketingSection title="Who to order from." sectionId="sellers">
                {bound.length === 0 ? (
                    sellers?.complete ? (
                        <p className="text-base text-ink-body leading-relaxed">No seller is bound to this process yet.</p>
                    ) : null
                ) : (
                    <ul className="[&>li]:border-b [&>li]:border-default text-base">
                        {bound.map((s) => (
                            <li key={s.address} className="py-2.5">
                                <Link href={sellerPageHref(s.address.toLowerCase())} className={PROSE_LINK}>
                                    {s.name || <code className="font-mono text-sm">{s.address}</code>}
                                </Link>
                            </li>
                        ))}
                    </ul>
                )}
            </MarketingSection>

            {processDesign?.faq && processDesign.faq.length > 0 && (
                <MarketingSection title="Questions about this trade." sectionId="faq">
                    <FaqList faq={processDesign.faq} />
                </MarketingSection>
            )}
        </>
    );
}

export function ProcessDesignsShowcase() {
    const params = useSearchParams();
    const slug = params?.get("slug") ?? null;
    const { read } = useProcessDesignChoices();
    const sellersByProcessDesign = useSellersByProcessDesign();
    // A card only for a row whose document loaded: a row still loading has
    // only its slug to show. A row whose document failed is dropped by
    // `useProcessDesignChoices`, so a slug missing here is not shown as unpublished.
    const rows = useMemo(
        () => (read.status === "present" ? read.value.filter((c) => !c.stakeWithdrawn) : []),
        [read],
    );
    const choices = rows.filter((c) => c.state === "loaded");
    // A registry read that answered nothing renders nothing, and one that
    // failed says so: never "nothing is published".
    if (read.status === "absent") return null;
    if (read.status === "failed") return <NetworkReadFailedNotice what="the published processes" testId="showcase-unread" />;
    const isLoading = read.status === "pending" || rows.some((c) => c.state === "loading");

    if (slug) {
        // A slug two designs share names neither (`matchDesignSlug`).
        const match = matchDesignSlug(rows, slug);
        const choice = match.kind === "one" ? choices.find((c) => hexEqual(c.processDesignHash, match.processDesignHash)) : undefined;
        if (!choice) {
            return (
                <MarketingSection title={isLoading ? "Reading the registry…" : "Not read."} sectionId="process-design">
                    <p className="text-base text-ink-body leading-relaxed">
                        {isLoading ? null : "No process at this address could be read from the network: none is registered under it, more than one begins with it, or its document could not be read."}{" "}
                        <Link href="/communities" className={PROSE_LINK}>Every process</Link>
                    </p>
                </MarketingSection>
            );
        }
        return <ProcessDesignDetail choice={choice} sellers={sellersByProcessDesign} />;
    }

    return (
        <MarketingSection title="Every published process." sectionId="process-designs">
            {choices.length === 0 ? (
                <p className="text-base text-ink-body leading-relaxed">
                    {isLoading ? "Reading the registry…" : "Nothing is published on this network yet."}
                </p>
            ) : (
                <ul className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-10">
                    {choices.map((c) => (
                        <ProcessDesignCard key={c.slug} choice={c} sellers={sellersByProcessDesign} />
                    ))}
                </ul>
            )}
        </MarketingSection>
    );
}
