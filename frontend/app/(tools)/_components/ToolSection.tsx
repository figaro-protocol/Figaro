import type { ReactNode } from "react";

/** One ruled section of a tool page, under its heading. `bottom` is the
 *  space below it, which each page sets for itself. */
export function ToolSection({ title, bottom, children }: { title: string; bottom: "pb-12" | "pb-16"; children: ReactNode }) {
    return (
        <section className={`container mx-auto px-6 ${bottom} max-w-3xl border-t border-default pt-12`}>
            <h2 className="text-heading-h2 text-ink-heading mb-6">
                {title}
            </h2>
            {children}
        </section>
    );
}
