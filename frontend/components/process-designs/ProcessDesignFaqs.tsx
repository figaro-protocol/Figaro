"use client";

import Link from "@/components/shared/Link";
import { MarketingSection } from "@/components/marketing/MarketingSection";
import { useProcessDesignChoices } from "@/lib/registries/processDesignChoices";
import { designerViewHref } from "@/lib/shared/designerViewHref";
import { presentValue } from "@/lib/shared/networkRead";
import { PROSE_LINK } from "@/components/shared/proseLink";
import { FaqList } from "@/components/process-designs/FaqList";

/**
 * The questions a party to a trade asks, answered by each published process design's
 * designer in its own document (`ProcessDesign.faq`). Read from the
 * the list of keys (process design kind) → IPFS at runtime: the users' FAQ never lists process designs;
 * it renders whatever the registry carries, today's and any published later.
 * The documents come through the one hydrated list every other surface reads
 * (`useProcessDesignChoices`): a group appears as its design's document verifies.
 * A process design with no `faq` is absent here; an empty registry renders nothing.
 */
export function ProcessDesignFaqs() {
    const { read } = useProcessDesignChoices();
    const groups = (presentValue(read) ?? []).flatMap((choice) => {
        const faq = choice.hydratedProcessDesign?.processDesign.faq;
        return faq?.length ? [{ slug: choice.slug, name: choice.name, faq }] : [];
    });

    if (groups.length === 0) return null;

    return (
        <MarketingSection title="Questions about a trade." sectionId="process-designs">
            <p className="text-base text-ink-body leading-relaxed mb-6">
                Each published process design answers its own questions, in its designer&apos;s words. They are read from the registry as this page opens.
            </p>
            {groups.map((g) => (
                <div key={g.slug} className="mb-8" data-testid="process-design-faq">
                    <h3 className="text-heading-h3 text-ink-heading mb-4">{g.name}</h3>
                    <FaqList faq={g.faq} />
                    <p className="mt-3 text-sm">
                        <Link href={designerViewHref(g.slug)} className={PROSE_LINK}>
                            The process design
                        </Link>
                    </p>
                </div>
            ))}
        </MarketingSection>
    );
}
