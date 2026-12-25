import type { ChangeEventHandler, ReactNode } from "react";

/**
 * ChoiceRow — one option of a choice: a radio or a checkbox and its words, in
 * a label whose whole row takes the click. The element is a raw `<input>`:
 * the Input primitive models neither kind. `testId` lands on the input;
 * `children` are the option's words.
 */
export function ChoiceRow({ type, name, checked, onChange, testId, children }: {
    type: "radio" | "checkbox";
    /** The group a radio belongs to. */
    name?: string;
    checked: boolean;
    onChange: ChangeEventHandler<HTMLInputElement>;
    testId?: string;
    children: ReactNode;
}) {
    return (
        <label className="flex items-center gap-2 text-xs text-ink-body cursor-pointer">
            <input type={type} name={name} checked={checked} onChange={onChange} data-testid={testId} className="accent-accent" />
            {children}
        </label>
    );
}
