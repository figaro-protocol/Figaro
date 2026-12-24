import React from "react";

/** What every icon takes: the `<svg>`'s own props, and `size` for a fixed box in place of `1em`. */
export type IconProps = React.SVGProps<SVGSVGElement> & { size?: number };

/** The frame every line icon is drawn in: a 24-unit box, the text's size and colour unless told otherwise, round 2-unit strokes. */
export function IconFrame({ size, children, ...props }: IconProps) {
    return (
        <svg width={size ?? "1em"} height={size ?? "1em"} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...props}>
            {children}
        </svg>
    );
}
