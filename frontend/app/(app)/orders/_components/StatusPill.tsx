import type { ReactNode } from "react";

const TONES = {
    muted: "border-default text-ink-muted",
    warning: "border-warning/30 bg-warning/10 text-warning-fg",
    info: "border-info/30 bg-info/10 text-info-fg",
    success: "border-success/30 bg-success/10 text-success-fg",
} as const;

/** The tone of a process's pill: resolved or still open. */
export function processTone(isResolved: boolean): keyof typeof TONES {
    return isResolved ? "success" : "info";
}

/** The status pill of an order's row on `/orders` and of the order page's
 *  heading (`size="page"`). */
export function StatusPill({ tone, size = "row", testId, children }: {
    tone: keyof typeof TONES;
    size?: "row" | "page";
    testId: string;
    children: ReactNode;
}) {
    return (
        <span
            className={`inline-flex items-center rounded-full border ${size === "page" ? "px-3 py-1" : "px-2.5 py-0.5"} text-xs font-semibold ${TONES[tone]}`}
            data-testid={testId}
        >
            {children}
        </span>
    );
}
