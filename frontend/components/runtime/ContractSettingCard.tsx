"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { useMounted } from "@/lib/shared/useMounted";
import { useContractSettingForm, type ContractSettingFormArgs } from "@/lib/composability/useContractSettingForm";

/** A browser setting's two buttons: change what is held, or name one where
 *  none is (`addLabel`), and clear what is held. */
export function SettingButtons({ testId, held, addLabel, onChange, onClear }: {
    testId: string;
    held: boolean;
    addLabel: string;
    onChange: () => void;
    onClear: () => void;
}) {
    return (
        <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={onChange} data-testid={`${testId}-change`}>
                {held ? "Change" : addLabel}
            </Button>
            {held && (
                <Button type="button" size="sm" variant="outline" onClick={onClear} data-testid={`${testId}-clear`}>
                    Clear
                </Button>
            )}
        </div>
    );
}

/** What a setting says before it accepts a value. */
export function BeforeList({ testId, lines }: { testId: string; lines: readonly string[] }) {
    return (
        <ol className="list-decimal pl-5 space-y-1 text-xs text-ink-body" data-testid={`${testId}-before`}>
            {lines.map((line) => <li key={line}>{line}</li>)}
        </ol>
    );
}

/** What every setting says of where it is kept. */
export const KEPT_IN_THIS_BROWSER = "The setting is kept in this browser only.";

/** The row where a setting's value is typed: the input, the button that takes
 *  the value (`action`), Cancel where there is something to go back to, and
 *  the reason a value was refused. */
export function SettingInputRow({ testId, placeholder, draft, onType, action, onCancel, refusal }: {
    testId: string;
    placeholder: string;
    draft: string;
    onType: (text: string) => void;
    action: { id: "save" | "check"; label: string; disabled?: boolean; run: () => void };
    onCancel?: () => void;
    refusal: string | null;
}) {
    return (
        <>
            <div className="flex items-center gap-2">
                <Input
                    type="text"
                    value={draft}
                    onChange={(e) => onType(e.target.value)}
                    placeholder={placeholder}
                    data-testid={`${testId}-input`}
                    className="flex-1 rounded px-2 py-1 text-xs font-mono"
                />
                <Button type="button" size="sm" variant="outline" disabled={action.disabled} onClick={action.run} data-testid={`${testId}-${action.id}`}>
                    {action.label}
                </Button>
                {onCancel && (
                    <Button type="button" size="sm" variant="ghost" onClick={onCancel} data-testid={`${testId}-cancel`}>
                        Cancel
                    </Button>
                )}
            </div>
            {refusal && (
                <p className="text-xs text-error-fg" data-testid={`${testId}-refused`}>{refusal}</p>
            )}
        </>
    );
}

/**
 * ContractSettingCard — the card where this browser names one contract for the
 * page's chain. What naming it does is said before an address is accepted
 * (`before`), the page checks the address on the chain, a refusal shows its
 * reason, and a contract that answers is shown (`answer`) before the visitor
 * names it in a second step. Nothing is defaulted: `current` says what holds
 * when none is named. `testId` prefixes every part's test id.
 */
export function ContractSettingCard<Answer extends { status: "answers" }>({
    testId, title, intro, form: args, noun, placeholder, before, current, answer,
}: {
    testId: string;
    title: string;
    intro?: ReactNode;
    form: ContractSettingFormArgs<Answer>;
    /** What is named, as in "Name a token" and "Name this token". */
    noun: string;
    placeholder: string;
    before: readonly string[];
    /** What is in force: `named` is the address shown in full, or null. */
    current: (named: ReactNode | null) => ReactNode;
    answer: (checked: Answer) => ReactNode;
}) {
    const mounted = useMounted();
    const form = useContractSettingForm(args);
    const { check, named } = form;

    // The setting lives in this browser's storage: nothing renders before mount.
    if (!mounted) return null;

    return (
        <Card className="p-6 space-y-3" data-testid={`${testId}-setting`}>
            <h2 className="text-sm font-semibold text-ink-heading">{title}</h2>
            {intro}
            <p className="text-xs text-ink-body" data-testid={`${testId}-current`}>
                {current(named ? <span className="font-mono break-all" data-testid={`${testId}-current-address`}>{named}</span> : null)}
            </p>
            {!form.editing && (
                <SettingButtons testId={testId} held={!!named} addLabel={`Name a ${noun}`} onChange={form.startEditing} onClear={form.clear} />
            )}
            {form.editing && (
                <div className="space-y-2" data-testid={`${testId}-form`}>
                    <BeforeList testId={testId} lines={before} />
                    <SettingInputRow
                        testId={testId}
                        placeholder={placeholder}
                        draft={form.draft}
                        onType={form.type}
                        action={{ id: "check", label: form.checking ? "Checking…" : "Check", disabled: form.checking, run: () => void form.runCheck() }}
                        onCancel={form.cancel}
                        refusal={form.refusal}
                    />
                    {check?.status === "answers" && (
                        <div className="space-y-1 text-xs text-ink-body" data-testid={`${testId}-answers`}>
                            {answer(check)}
                            <Button type="button" size="sm" variant="outline" onClick={form.accept} data-testid={`${testId}-save`}>
                                Name this {noun}
                            </Button>
                        </div>
                    )}
                </div>
            )}
        </Card>
    );
}
