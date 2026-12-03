"use client";

import Link from "@/components/shared/Link";
import { cn } from "@/lib/shared/utils";

export interface StepIndicatorStep {
    /** Stable id: the key and what `currentStepId` names. */
    id: string;
    label: string;
    /** A step to the left of the current one links here when given; a step
     *  with no `href` is never a link. */
    href?: string;
}

interface StepIndicatorProps {
    steps: readonly StepIndicatorStep[];
    /** The step the page is on; null marks none (nothing is filled). */
    currentStepId: string | null;
    /** The list's accessible name. */
    label: string;
    testId?: string;
}

/**
 * Horizontal step-bar: the member wizard's progress, and the acts of an
 * order at checkout and at `/sign`.
 *
 * Position-only rendering: a step is filled (bg-ink-primary + text-paper)
 * if it is the current step OR any step to the left of the current step.
 * Steps to the right of current render as outline (border-default +
 * text-ink-muted). The caller derives the current step; the indicator reads
 * no data and stores nothing.
 */
export function StepIndicator({ steps, currentStepId, label, testId }: StepIndicatorProps) {
    const currentIndex = steps.findIndex((s) => s.id === currentStepId);

    return (
        <ol
            className="flex flex-wrap items-center gap-1.5 text-xs"
            aria-label={label}
            data-testid={testId}
        >
            {steps.map((step, index) => {
                const isCurrent = index === currentIndex;
                const isPast = currentIndex >= 0 && index < currentIndex;
                const isVisited = isCurrent || isPast;

                const circleClasses = cn(
                    "w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0",
                    isVisited
                        ? "bg-ink-primary text-paper"
                        : "border border-default text-ink-muted",
                );

                // One line on EVERY viewport: on
                // small screens only the current step keeps its label — the
                // rest show as numbered circles.
                const labelClasses = cn(
                    "whitespace-nowrap",
                    isCurrent ? "font-semibold text-ink-heading" : "text-ink-muted hidden sm:inline",
                );

                const content = (
                    <span className="flex items-center gap-2">
                        <span className={circleClasses}>{index + 1}</span>
                        <span className={labelClasses}>{step.label}</span>
                    </span>
                );

                return (
                    <li
                        key={step.id}
                        className="flex items-center gap-1.5"
                        aria-current={isCurrent ? "step" : undefined}
                    >
                        {isPast && step.href ? (
                            <Link href={step.href} className="hover:text-ink-heading transition-colors">
                                {content}
                            </Link>
                        ) : (
                            content
                        )}
                        {index < steps.length - 1 && (
                            <span
                                aria-hidden="true"
                                className={cn(
                                    "w-3 sm:w-5 h-px",
                                    isPast ? "bg-ink-heading" : "bg-default",
                                )}
                            />
                        )}
                    </li>
                );
            })}
        </ol>
    );
}
