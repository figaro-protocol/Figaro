import { plural } from "@/lib/shared/utils";
import type { BaseFigureProps } from "@/components/figures/BaseFigureProps";
import { FigureFrame } from "@/components/figures/FigureFrame";
import { cn } from "@/lib/shared/utils";

/** One ring of the rosette: the short label the figure writes on it and the
 *  list beside the figure repeats. */
export interface BelongingRing {
    label: string;
}

/** A process design's ring. `within` is the index of the token ring it is
 *  drawn inside, for a design that token gates; null for a design that stands
 *  free. `gateUnread` draws the ring dashed: whether a token gates the design
 *  was not read. */
export interface BelongingDesignRing extends BelongingRing {
    within: number | null;
    gateUnread: boolean;
}

export interface BelongingFigureProps extends BaseFigureProps {
    tokens: readonly BelongingRing[];
    designs: readonly BelongingDesignRing[];
}

/**
 * Belonging as a rosette, read from one wallet: a heavy ring for each token
 * and a light ring for each process design, every ring passing through the
 * one wallet at the centre, so the wallet is where they all meet.
 *
 * A process design a token gates is drawn inside that token's ring, on the
 * same axis and touching it at the wallet: the two are one market, and the
 * drawing keeps them together. Several designs one token gates nest inside
 * it. A design no token gates stands on an axis of its own, and one whose
 * gate was not read is dashed. Line weight, dashes, position and the label on
 * each ring carry all of it; no colour does. The names are in the list the
 * page sets beside the figure, by the same labels.
 */

const CX = 200;
const CY = 170;
const TOKEN_R = 64;
const NEST_STEP = 14;
const FREE_R = 34;

export function BelongingFigure({ idPrefix = "belonging", className, svgProps, tokens, designs }: BelongingFigureProps) {
    const axis = (i: number, n: number, phase: number) => -Math.PI / 2 + phase + (i * 2 * Math.PI) / Math.max(n, 1);
    // A ring of radius r through the centre has its own centre r along its axis.
    const ringAt = (angle: number, r: number) => ({ cx: CX + r * Math.cos(angle), cy: CY + r * Math.sin(angle), r });
    const labelAt = (angle: number, distance: number) => ({ x: CX + distance * Math.cos(angle), y: CY + distance * Math.sin(angle) + 3 });

    const tokenRings = tokens.map((t, i) => {
        const angle = axis(i, tokens.length, 0);
        return { ...t, angle, ...ringAt(angle, TOKEN_R), at: labelAt(angle, 2 * TOKEN_R + 10) };
    });
    const nestedIn = new Map<number, number>();
    const free = designs.filter((d) => d.within === null || !tokenRings[d.within]);
    let freeSeen = 0;
    const designRings = designs.map((d) => {
        const host = d.within === null ? undefined : tokenRings[d.within];
        if (host && d.within !== null) {
            const depth = nestedIn.get(d.within) ?? 0;
            nestedIn.set(d.within, depth + 1);
            const siblings = designs.filter((o) => o.within === d.within).length;
            const step = Math.min(NEST_STEP, (TOKEN_R - 10) / (siblings + 1));
            const r = TOKEN_R - step * (depth + 1);
            return { ...d, ...ringAt(host.angle, r), at: labelAt(host.angle, 2 * r - 7) };
        }
        const angle = axis(freeSeen++, free.length, tokens.length > 0 ? Math.PI / tokens.length : 0);
        return { ...d, ...ringAt(angle, FREE_R), at: labelAt(angle, 2 * FREE_R + 9) };
    });

    const inside = designs.flatMap((d) => (d.within !== null && tokens[d.within] ? [`${d.label} inside ${tokens[d.within].label}`] : []));
    const dashed = designs.filter((d) => d.gateUnread).map((d) => d.label);
    const desc = [
        `${plural(tokens.length, "heavy ring", "heavy rings")}, one for each token, labelled ${tokens.map((t) => t.label).join(", ") || "none"}; `,
        `${plural(designs.length, "light ring", "light rings")}, one for each process design, labelled ${designs.map((d) => d.label).join(", ") || "none"}. `,
        "Every ring passes through the one wallet at the centre. ",
        inside.length > 0 ? `A light ring inside a heavy ring is a process design that token gates: ${inside.join(", ")}. ` : "",
        dashed.length > 0 ? `A dashed light ring is a process design whose token gate was not read: ${dashed.join(", ")}. ` : "",
        "The list beside the figure names each ring by its label.",
    ].join("");

    return (
        <FigureFrame
            idPrefix={idPrefix}
            className={cn("max-w-sm mx-0", className)}
            svgProps={svgProps}
            viewBox="40 20 320 300"
            title="Belonging: the tokens and the process designs this wallet stands in, every ring through the one wallet"
            desc={desc}
        >
            {tokenRings.map((r) => (
                <circle key={`token-${r.label}`} data-ring="token" cx={r.cx} cy={r.cy} r={r.r} strokeWidth={2.5} fill="none" className="stroke-ink-primary" />
            ))}
            {designRings.map((r) => (
                <circle
                    key={`design-${r.label}`}
                    data-ring="design"
                    data-within={r.within === null ? undefined : tokens[r.within]?.label}
                    cx={r.cx}
                    cy={r.cy}
                    r={r.r}
                    strokeWidth={0.75}
                    strokeDasharray={r.gateUnread ? "3 3" : undefined}
                    fill="none"
                    className="stroke-ink-primary"
                />
            ))}
            {[...tokenRings, ...designRings].map((r) => (
                <text key={`label-${r.label}`} x={r.at.x} y={r.at.y} textAnchor="middle" fontSize={9} className="fill-ink-primary">
                    {r.label}
                </text>
            ))}
            <circle cx={CX} cy={CY} r={5} className="fill-ink-primary" />
        </FigureFrame>
    );
}
