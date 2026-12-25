import type { ReactNode, SVGProps } from "react";
import { cn } from "@/lib/shared/utils";

/** The <figure>'s measure on the content rail, and the <figcaption>'s
 *  class: a plain-HTML figure, which has no SVG to frame, wears the same two. */
export const FIGURE_MEASURE = "w-full max-w-xl mx-auto";
export const FIGCAPTION = "mt-3 text-center text-sm text-ink-muted";

/**
 * The shared chrome of every SVG content figure: a `<figure>` on the
 * content rail wrapping one accessible `<svg role="img">` whose
 * `<title>`/`<desc>` pair is minted under `idPrefix` (the collision
 * guard `BaseFigureProps` documents), plus the standard `<figcaption>`.
 * Each figure keeps its own drawing (the SVG children) and any fields
 * of its own; plain-HTML figures (the stack must read
 * as TEXT) do not use this frame.
 */
export interface FigureFrameProps {
    /** Base id for the accessible <title>/<desc> pair. */
    idPrefix: string;
    /** Accessible <title> text. A plain string: React 19 renders a <title>'s
     *  child only as one string, and the server prints any element there as
     *  "[object Object]", which the client then fails to hydrate (React #418). */
    title: string;
    /** Accessible <desc> text. */
    desc: ReactNode;
    viewBox: string;
    /** The figure stands on the wider rail (`max-w-2xl`) instead of the content rail. */
    wide?: boolean;
    /** Page-provided class, merged onto the <figure> after its measure. */
    className?: string;
    /** Extra classes on the <svg> (e.g. a currentColor context). */
    svgClassName?: string;
    svgProps?: SVGProps<SVGSVGElement>;
    /** The <figcaption>; omitted when the figure carries none. */
    caption?: ReactNode;
    /** Chrome rendered inside the <figure> before the SVG (e.g. an HTML legend). */
    beforeSvg?: ReactNode;
    /** The drawing. */
    children: ReactNode;
}

export function FigureFrame({
    idPrefix,
    title,
    desc,
    viewBox,
    wide = false,
    className,
    svgClassName,
    svgProps,
    caption,
    beforeSvg,
    children,
}: FigureFrameProps) {
    const titleId = `${idPrefix}-title`;
    const descId = `${idPrefix}-desc`;

    return (
        <figure className={cn(wide ? "w-full max-w-2xl mx-auto" : FIGURE_MEASURE, className)}>
            {beforeSvg}
            <svg
                viewBox={viewBox}
                role="img"
                aria-labelledby={`${titleId} ${descId}`}
                className={cn("w-full h-auto", svgClassName)}
                style={{ maxWidth: "100%" }}
                {...svgProps}
            >
                <title id={titleId}>{title}</title>
                <desc id={descId}>{desc}</desc>
                {children}
            </svg>
            {caption != null && (
                <figcaption className={FIGCAPTION}>{caption}</figcaption>
            )}
        </figure>
    );
}
