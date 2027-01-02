import type { ChangeEventHandler, ReactNode } from "react";
import { cn } from "@/lib/shared/utils";

/**
 * ChoiceRow — one option of a choice: a radio or a checkbox and its words, in
 * a label whose whole row takes the click. The element is a raw `<input>`:
 * the Input primitive models neither kind. `testId` lands on the input;
 * `children` are the option's words.
 */
export function ChoiceRow({ type, name, value, checked, onChange, disabled, testId, rowTestId, className = "flex items-center gap-2 text-xs text-ink-body cursor-pointer", plain = false, inputClassName, children }: {
    type: "radio" | "checkbox";
    /** The group a radio belongs to. */
    name?: string;
    value?: string;
    checked: boolean;
    onChange: ChangeEventHandler<HTMLInputElement>;
    disabled?: boolean;
    testId?: string;
    /** A test id for the whole row, where its words are read as one. */
    rowTestId?: string;
    /** The row's classes, where it is laid out unlike the others. */
    className?: string;
    /** The input keeps the browser's own colour. */
    plain?: boolean;
    /** The input's own offset, where the words run over several lines. */
    inputClassName?: string;
    children: ReactNode;
}) {
    return (
        <label className={className} data-testid={rowTestId}>
            <input type={type} name={name} value={value} checked={checked} onChange={onChange} disabled={disabled} data-testid={testId} className={cn(!plain && "accent-accent", inputClassName) || undefined} />
            {children}
        </label>
    );
}
