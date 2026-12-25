import type { ReactNode } from "react";

/** One headed section of a review: the small heading, then what it heads. */
export function ReviewSection({ title, testId, className, children }: {
    title: string;
    testId?: string;
    className?: string;
    children: ReactNode;
}) {
    return (
        <section className={className} data-testid={testId}>
            <h3 className="text-xs font-semibold text-ink-muted mb-2">{title}</h3>
            {children}
        </section>
    );
}
