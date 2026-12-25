"use client";

/**
 * One process design row in a wizard multi-select (a member BINDS on the
 * process designs step, and SUBSCRIBES on the buyer step — same row,
 * different verb): checkbox + name + the designer's summary + slug + shape
 * line + network targets + an Inspect link into the designer's read-only view.
 *
 * The name and the summary are the designer's own words, read from the pinned
 * process design; the slug is secondary, and is all a reader gets when the process design
 * carries no editorial prose (or has not resolved yet) — never invented words.
 *
 * `children` renders inside the Card below the row (e.g. the process designs step's
 * co-seller editors for a checked row).
 *
 * `testIdPrefix` namespaces the row/shape/inspect testids — these are
 * e2e contracts (`seller-process-design-*` / `buyer-process-design-*`); keep them
 * stable.
 */

import type { ReactNode } from "react";
import Link from "@/components/shared/Link";
import { designerViewHref } from "@/lib/shared/designerViewHref";
import { Card } from "@/components/ui/Card";
import type { ProcessDesignChoice } from "@/lib/registries/processDesignChoices";
import { ProcessDesignShapeLine } from "@/components/process-designs/ProcessDesignShapeLine";

export function ProcessDesignChoiceRow({
    choice,
    checked,
    onToggle,
    testIdPrefix,
    children,
}: {
    choice: ProcessDesignChoice;
    checked: boolean;
    onToggle: () => void;
    testIdPrefix: string;
    children?: ReactNode;
}) {
    return (
        <Card
            className={`p-4 transition-colors ${checked ? "border-ink-heading" : ""}`}
            data-testid={`${testIdPrefix}-row-${choice.slug}`}
        >
            <div className="flex items-start gap-3">
                <label className="flex items-start gap-3 cursor-pointer flex-1 min-w-0">
                    {/* Raw: a checkbox, which the Input primitive does not model. */}
                    <input
                        type="checkbox"
                        checked={checked}
                        onChange={onToggle}
                        className="mt-1 accent-accent"
                    />
                    <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-baseline justify-between gap-2">
                            <span className="font-semibold text-ink-heading truncate">
                                {choice.name}
                            </span>
                            <code className="text-xs text-ink-muted font-mono shrink-0">
                                {choice.slug}
                            </code>
                        </div>
                        {choice.summary && (
                            <p
                                className="text-xs text-ink-body"
                                data-testid={`${testIdPrefix}-summary-${choice.slug}`}
                            >
                                {choice.summary}
                            </p>
                        )}
                        <ProcessDesignShapeLine
                            choice={choice}
                            className="text-[11px]"
                            testId={`${testIdPrefix}-shape-${choice.slug}`}
                        />
                        <p className="text-xs text-ink-muted">
                            Networks: {choice.networkTargets.join(", ")}
                        </p>
                    </div>
                </label>
                <Link
                    href={designerViewHref(choice.slug)}
                    target="_blank"
                    rel="noopener"
                    className="text-xs px-3 py-1.5 rounded border border-default bg-paper hover:border-default-strong text-ink-body text-center shrink-0"
                    data-testid={`${testIdPrefix}-inspect-${choice.slug}`}
                >
                    Inspect ↗
                </Link>
            </div>
            {children}
        </Card>
    );
}
