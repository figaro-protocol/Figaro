import type { ReactNode } from "react";

/**
 * The strip under a landing's hero: the page's one call to action, then a rule
 * and one short line for each reader the page serves, side by side from the
 * medium breakpoint up.
 *
 * `(marketing)` only: no client hooks.
 */
export function HeroActionStrip({ action, lines }: { action: ReactNode; lines: readonly string[] }) {
    return (
        <section className="container mx-auto px-6 pb-12 max-w-3xl">
            <div className="flex flex-wrap gap-4 mb-10">{action}</div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-x-8 gap-y-6 border-t border-default pt-8">
                {lines.map((line) => (
                    <p key={line} className="text-sm text-ink-body leading-relaxed">{line}</p>
                ))}
            </div>
        </section>
    );
}
