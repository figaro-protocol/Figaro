import type { ReactNode } from "react";

/** The small label above a part of a page: a card's or a header's title line. */
export function SectionLabel({ children }: { children: ReactNode }) {
    return <p className="text-xs font-semibold text-ink-muted mb-1">{children}</p>;
}
