import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { Breadcrumb } from "@/components/shared/Breadcrumb";
import { tagEntry, tagIndex, tagSlug } from "@/app/(marketing)/_lib/paperGroups";
import { PaperRow } from "./PaperRow";

type TagKind = "for" | "on";

export interface TagRouteProps {
    params: Promise<{ tag: string }>;
}

/** The `[tag]` of every entry of `kind`. */
export const tagParams = (kind: TagKind) => tagIndex(kind).map((t) => ({ tag: t.slug }));

export async function tagMetadata(kind: TagKind, params: TagRouteProps["params"]): Promise<Metadata> {
    const { tag } = await params;
    const label = tagEntry(kind, tag)?.label ?? tag;
    return withOg({
        title: `${label} — Working Groups — Figaro`,
        description: `The papers that treat ${label}: each with its summary, keywords, and discipline.`,
    });
}

/**
 * One entry of the reader's index: every paper under one industry (`for`)
 * or one keyword (`on`), with title, summary, keywords, and discipline.
 * Both `[tag]` routes render this; the entry set is derived from the
 * registry, so a paper that gains a keyword gains a page.
 */
export function TagPage({ kind, slug }: { kind: TagKind; slug: string }) {
    const entry = tagEntry(kind, slug);
    if (!entry) return null;
    const noun = kind === "for" ? "industry" : "keyword";
    return (
        <>
            {/* The trail sits BEFORE the hero, in the container wrapper
                `/agents/worked-example` already uses. It cannot ride
                the hero's `lead`: that entry renders inside a <p>, the HTML
                parser closes a <p> at any <nav>, and the relocated node makes
                the browser's DOM differ from React's tree — a hydration
                mismatch (React #418/#423) on all 200 tag pages. */}
            <div className="container mx-auto px-6 pt-8">
                <Breadcrumb
                    items={[
                        { label: "Working groups", href: "/working-groups" },
                        { label: kind === "for" ? "By industry" : "By keyword", href: "/working-groups#index" },
                        { label: entry.label },
                    ]}
                />
            </div>
            <MarketingHero
                title={entry.label}
                lead={
                    <>
                        {entry.papers.length} {entry.papers.length === 1 ? "paper" : "papers"} carry this {noun}. Each is listed with what it treats and the discipline it sits in.
                    </>
                }
            />
            <MarketingSection>
                <ul className="space-y-8 max-w-2xl">
                    {entry.papers.map((p) => (
                        <PaperRow key={p.href} paper={p} group={p.group} highlight={kind === "on" ? entry.slug : undefined} />
                    ))}
                </ul>
                <p className="text-xs text-ink-muted mt-10">
                    <Link href="/working-groups#index" className="underline">The whole index</Link>, by industry and by keyword. A paper&apos;s slug in this index is {tagSlug(entry.label)}.
                </p>
            </MarketingSection>
        </>
    );
}
