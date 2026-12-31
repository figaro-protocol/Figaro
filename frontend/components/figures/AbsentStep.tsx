/** The sign of a step a mechanism does not have: a crossed circle of radius
 *  `r` around the point (`x`, `y`), its stroke reaching `reach` each way. */
export function AbsentStep({ x, y, r, reach }: { x: number; y: number; r: number; reach: number }) {
    return (
        <g transform={`translate(${x}, ${y})`}>
            <circle r={r} className="fill-paper stroke-ink-faint" strokeWidth="1.25" />
            <line x1={-reach} y1={reach} x2={reach} y2={-reach} className="stroke-ink-faint" strokeWidth="1.25" />
        </g>
    );
}
