import type { ReactNode } from "react";
import { CtaLink } from "@/components/marketing/CtaLink";

/** One subject of a landing: a declarative sentence as its heading, one
 *  paragraph, and the button to the page that owns the how. */
export interface Subject {
    line: string;
    body: ReactNode;
    cta: string;
    href: string;
}

/** The grid of subjects every landing (`/core`, `/terms`, `/participate`,
 *  `/research`) shows. The builder documentation is a separate build under
 *  `/docs/`, so a link there is a plain anchor. */
export function SubjectGrid({ subjects }: { subjects: readonly Subject[] }) {
    return (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-10 gap-y-10 border-t border-default pt-10">
            {subjects.map((s) => (
                <div key={s.href} className="flex flex-col">
                    <h2 className="text-heading-h3 text-ink-heading mb-2">{s.line}</h2>
                    <p className="text-base text-ink-body leading-relaxed grow">{s.body}</p>
                    <div className="mt-4">
                        <CtaLink href={s.href} external={s.href.startsWith("/docs/")}>{s.cta}</CtaLink>
                    </div>
                </div>
            ))}
        </div>
    );
}
