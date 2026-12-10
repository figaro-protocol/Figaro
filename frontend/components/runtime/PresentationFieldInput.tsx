"use client";

/**
 * PresentationFieldInput — the input of a string field whose declared format
 * is the presentation format (`PRESENTATION_FORMAT`,
 * `@figaro-protocol/sdk/clauses`), registered in `fieldFormatInputs.tsx`.
 *
 * The party pastes, or loads from a file, the presentation its own credential
 * wallet produced; this site bundles no credential wallet. The text is read as
 * the format (`readPresentationText`) and kept in its canonical form; text
 * that is not a presentation is refused with the reason, and the field then
 * holds no value. A value the surrounding surface already holds is offered as
 * a one-click fill (`presets`). On a private field the input says what
 * becomes of it: this browser keeps the content, and the chain carries only
 * its fingerprint. Names no clause and no field.
 */

import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { readPresentationText } from "@/lib/checkout/presentationCheck";
import { fieldValueIsWithheld } from "@/components/runtime/fieldPublication";
import type { FieldFormatInputProps } from "@/components/runtime/fieldFormatInputs";

export function PresentationFieldInput({ value, onChange, testId, disposition, enclosingPrivate, presets }: FieldFormatInputProps) {
    const [draft, setDraft] = useState(value);
    const [refusal, setRefusal] = useState<string | null>(null);
    const fileInput = useRef<HTMLInputElement>(null);

    const take = (text: string) => {
        setDraft(text);
        if (text.trim() === "") {
            setRefusal(null);
            onChange(undefined);
            return;
        }
        const read = readPresentationText(text);
        if (read.ok) {
            setRefusal(null);
            onChange(read.encoded);
        } else {
            setRefusal(read.reason);
            onChange(undefined);
        }
    };

    const load = async (file: File | undefined) => {
        if (!file) return;
        take(await file.text());
    };

    return (
        <div className="space-y-1.5">
            <Textarea
                rows={5}
                value={draft}
                onChange={(e) => take(e.target.value)}
                placeholder="Paste the presentation your credential wallet made, as JSON"
                className="rounded font-mono text-[11px]"
                data-testid={testId}
            />
            <div className="flex flex-wrap gap-2">
                <Button type="button" size="compact" variant="outline" onClick={() => fileInput.current?.click()} data-testid={`${testId}-load`}>
                    Load from a file
                </Button>
                {(presets ?? []).map((preset) => (
                    <Button key={preset.label} type="button" size="compact" variant="outline" onClick={() => take(preset.value)} data-testid={`${testId}-preset`}>
                        {preset.label}
                    </Button>
                ))}
            </div>
            {/* Raw: a hidden file picker, which the Input primitive does not model. */}
            <input
                ref={fileInput}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => { void load(e.target.files?.[0]); e.target.value = ""; }}
                data-testid={`${testId}-file`}
            />
            {refusal && (
                <p className="text-xs text-error-fg break-all" role="alert" data-testid={`${testId}-refused`}>
                    Not a presentation: {refusal}
                </p>
            )}
            {value !== "" && !refusal && (
                <p className="text-xs text-ink-muted" data-testid={`${testId}-read`}>
                    Read as a presentation. Whether it verifies is the counterparty&apos;s check.
                </p>
            )}
            {fieldValueIsWithheld({ disposition, enclosingPrivate }) && (
                <p className="text-xs text-ink-muted" data-testid={`${testId}-private`}>
                    Private: this browser keeps the presentation, and the chain carries only its fingerprint,
                    blinded by a fresh random value.
                </p>
            )}
        </div>
    );
}
