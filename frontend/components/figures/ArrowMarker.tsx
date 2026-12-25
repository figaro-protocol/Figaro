/**
 * The standard figure arrowhead — ONE geometry for every content figure
 * that draws directed edges (figures share a 400-unit-wide coordinate
 * space, so the marker size is uniform by design). Render inside the
 * figure's `<defs>`; mint `id` under the figure's `idPrefix` so two
 * instances on one page cannot collide. A figure whose arrows carry
 * per-edge color (currentColor) defines its own marker instead.
 *
 * `payment` is the head of a payment's line in the exchange figures: one
 * step smaller, in the heading ink the payment is drawn in.
 */
export function ArrowMarker({ id, payment = false }: { id: string; payment?: boolean }) {
    const size = payment ? "5" : "6";
    return (
        <marker
            id={id}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth={size}
            markerHeight={size}
            orient="auto-start-reverse"
        >
            <path d="M0,0 L10,5 L0,10 z" className={payment ? "fill-ink-heading" : "fill-ink-muted"} />
        </marker>
    );
}

/**
 * A straight branch of an exchange figure from one point to another, with the
 * arrowhead (`arrowId`, an `ArrowMarker`) at its midpoint: two lines, the
 * first ending in the head.
 */
export function MidArrowBranch({ from, to, arrowId }: { from: readonly [number, number]; to: readonly [number, number]; arrowId: string }) {
    const mid = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    return (
        <>
            <line x1={from[0]} y1={from[1]} x2={mid[0]} y2={mid[1]} strokeWidth="1.5" className="stroke-ink-muted" markerEnd={`url(#${arrowId})`} />
            <line x1={mid[0]} y1={mid[1]} x2={to[0]} y2={to[1]} strokeWidth="1.5" className="stroke-ink-muted" />
        </>
    );
}
