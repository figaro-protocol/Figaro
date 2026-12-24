import React from "react";
import { cn } from "@/lib/shared/utils";

interface FormFieldProps {
    label: string;
    children: React.ReactNode;
    className?: string;
    inputId?: string;
    error?: string | null;
    required?: boolean;
}

// Tokens per lib/shared/designTokenValues.ts. Status TEXT goes through the `-fg`
// channel — `text-error-fg` (5.56:1 on canvas, 6.07:1 on paper), never the
// bare `text-error`, which is the fill/border/ring/icon value. For error
// the two hexes coincide; naming the channel is what keeps the rule one
// rule. The asterisk is aria-hidden: the accessible required signal is the
// control's own `required` / `aria-required`, not this glyph.
export function FormField({ label, children, className, inputId, error, required }: FormFieldProps) {
    const errorId = error && inputId ? `${inputId}-error` : undefined;
    return (
        <div className={`flex flex-col${className ? ` ${className}` : ""}`}>
            <label htmlFor={inputId} className="text-xs text-ink-primary mb-1">
                {label}{required && <span className="text-error-fg ml-0.5" aria-hidden="true">*</span>}
            </label>
            {children}
            {error && errorId && (
                <p id={errorId} className="text-xs text-error-fg mt-1" role="alert">{error}</p>
            )}
        </div>
    );
}

/**
 * The attributes Input, Select and Textarea share, so the three read as one
 * control: the form-input shape, the error state and the link to the error
 * text a `FormField` renders. Every color, border and ring value resolves to a
 * token in lib/shared/designTokenValues.ts. `min-h-11` (44px), not a fixed
 * height, is the WCAG 2.5.5 Target Size floor. The focus indicator is
 * `focus-visible:` rather than `focus:` so a pointer click draws no ring; it
 * supersedes the globals.css `:focus-visible` base rule, so the outline and
 * the ring don't double up. `placeholder` is the placeholder's color, for a
 * control that shows one.
 */
export function formControlAttributes(
    { hasError, errorId, className }: { hasError?: boolean; errorId?: string; className?: string },
    placeholder: "" | "placeholder:text-ink-muted" = "",
) {
    return {
        "aria-invalid": hasError || undefined,
        "aria-describedby": errorId || undefined,
        className: cn(
            "flex min-h-11 w-full rounded-tile border border-default bg-surface px-3 py-2 text-ink-primary text-sm",
            placeholder,
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:border-default-strong disabled:cursor-not-allowed disabled:opacity-50",
            hasError && "border-error focus-visible:ring-error focus-visible:border-error",
            className,
        ),
    };
}
