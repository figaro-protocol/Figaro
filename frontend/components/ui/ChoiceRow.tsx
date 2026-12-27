import type { ChangeEventHandler, ReactNode } from "react";

/**
 * ChoiceRow — one option of a choice: a radio or a checkbox and its words, in
 * a label whose whole row takes the click. The element is a raw `<input>`:
 * the Input primitive models neither kind. `testId` lands on the input;
 * `children` are the option's words.
 */
export function ChoiceRow({ type, name, value, checked, onChange, testId, className = "flex items-center gap-2 text-xs text-ink-body cursor-pointer", plain = false, children }: {
    type: "radio" | "checkbox";
    /** The group a radio belongs to. */
    name?: string;
    value?: string;
    checked: boolean;
    onChange: ChangeEventHandler<HTMLInputElement>;
    testId?: string;
    /** The row's classes, where it is laid out unlike the others. */
    className?: string;
    /** The input keeps the browser's own colour. */
    plain?: boolean;
    children: ReactNode;
}) {
    return (
        <label className={className}>
            <input type={type} name={name} value={value} checked={checked} onChange={onChange} data-testid={testId} className={plain ? undefined : "accent-accent"} />
            {children}
        </label>
    );
}
