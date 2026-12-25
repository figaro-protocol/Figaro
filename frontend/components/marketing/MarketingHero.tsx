import type { ReactNode } from "react";
import { Breadcrumb } from "@/components/shared/Breadcrumb";
import type { BreadcrumbItem } from "@/lib/shared/breadcrumb";

interface MarketingHeroProps {
    /** H1 title. */
    title: string;
    /** Optional short line rendered directly under the H1, above the lead —
     *  companion copy to the title (e.g. a tagline), never an eyebrow (which
     *  would sit ABOVE the H1 — banned per the no-marketing-hero-eyebrow rule). */
    tagline?: string;
    /** Optional lead paragraph. */
    lead?: ReactNode;
    /** Anything additional below the lead — extra paragraphs, callouts, etc. */
    children?: ReactNode;
    /** The trail of a page two or more levels deep, root first. It stands
     *  BEFORE the hero, in a container of its own, and never inside `lead`:
     *  the lead is a <p>, the HTML parser closes a <p> at the trail's <nav>,
     *  and the relocated node fails hydration (React #418/#423). */
    breadcrumb?: BreadcrumbItem[];
}

/**
 * Marketing-tier hero. H1 + optional tagline + optional lead + arbitrary
 * children, under the page's breadcrumb when it has one. No eyebrow — banned on marketing pages per the
 * no-marketing-hero-eyebrow rule.
 */
export function MarketingHero({ title, tagline, lead, children, breadcrumb }: MarketingHeroProps) {
    return (
        <>
            {breadcrumb && (
                <div className="container mx-auto px-6 pt-8">
                    <Breadcrumb items={breadcrumb} />
                </div>
            )}
            <section className="container mx-auto px-6 pt-24 pb-12 max-w-3xl">
                <h1 className="text-heading-h1 text-ink-heading mt-0 mb-6">
                    {title}
                </h1>
                {tagline && (
                    <p className="text-body-lead text-ink-heading font-medium mb-4">
                        {tagline}
                    </p>
                )}
                {lead && (
                    <p className="text-body-lead text-ink-muted max-w-2xl">
                        {lead}
                    </p>
                )}
                {children}
            </section>
        </>
    );
}
