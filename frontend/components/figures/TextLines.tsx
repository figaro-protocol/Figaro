import type { ReactNode, SVGProps } from "react";

/**
 * Lines of text in a figure, one `<text>` each: the first at `y`, each next
 * one `leading` units lower, all at `x`. Every other attribute (the size, the
 * fill class, the anchor) is the `<text>` element's own.
 */
export function TextLines({
    lines,
    x,
    y,
    leading,
    ...text
}: { lines: readonly ReactNode[]; x: number; y: number; leading: number } & Omit<SVGProps<SVGTextElement>, "x" | "y">) {
    return (
        <>
            {lines.map((line, i) => (
                <text key={i} x={x} y={y + i * leading} {...text}>
                    {line}
                </text>
            ))}
        </>
    );
}
