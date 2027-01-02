import { nearResolveCeiling } from "@/lib/shared/resolveCeiling";

/** How many orders a process holds against how many one resolution can reach
 *  on this chain: the figure a party reads before it bonds into the process
 *  and while the process is open, in the warning ink near the limit. */
export function ResolveCapacityFigure({ capacity }: { capacity: { activeOrderCount: number; remaining: number; cap: number } }) {
    return (
        <span className={`font-medium ${nearResolveCeiling(capacity) ? "text-warning-fg" : "text-ink-primary"}`}>
            {capacity.activeOrderCount} / {capacity.cap} resolvable in one call
        </span>
    );
}
