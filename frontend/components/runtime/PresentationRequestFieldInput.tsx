"use client";

/**
 * PresentationRequestFieldInput — the input of a string field whose declared
 * format is the presentation request format (`PRESENTATION_REQUEST_FORMAT`,
 * `@figaro-protocol/sdk/clauses`), registered in `fieldFormatInputs.tsx`.
 * The field is a term, so in the reference tooling the designer fills it on
 * the designer's pages (`block.design.fills`).
 *
 * Its parts are the format's keys: which party of the order presents, the
 * standard by an open identifier, what must be shown in the standard's own
 * terms (JSON), the issuers accepted (one per line; none accepts any issuer
 * and leaves the counterparty to judge it), and, where the standard needs
 * them, the oldest status accepted and a circuit's key. The value is the
 * request's canonical JSON (`encodePresentationRequest`); a part that breaks
 * the format is named with the reason, and the field then holds no value.
 * Names no clause, no field and no standard.
 */

import { useState } from "react";
import { encodePresentationRequest, parsePresentationRequest, type PresentationRequestV1 } from "@figaro-protocol/sdk/clauses";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { safeJsonParse } from "@/lib/shared/safeJson";
import { extractErrorMessage } from "@/lib/shared/errors";
import type { FieldFormatInputProps } from "@/components/runtime/fieldFormatInputs";

interface RequestParts {
    holder: string;
    standard: string;
    query: string;
    issuers: string;
    maxStatusAge: string;
    circuitKey: string;
}

/** The parts a held value opens into; empty parts for no value. */
function partsOf(value: string): RequestParts {
    const read = parsePresentationRequest(value);
    if (!read.ok) return { holder: "", standard: "", query: "", issuers: "", maxStatusAge: "", circuitKey: "" };
    const r = read.value;
    return {
        holder: r.holder,
        standard: r.standard,
        query: JSON.stringify(r.query, null, 2),
        issuers: r.issuers.join("\n"),
        maxStatusAge: r.maxStatusAge === undefined ? "" : String(r.maxStatusAge),
        circuitKey: r.circuitKey ?? "",
    };
}

/** The request's canonical JSON, or why the parts are not one. */
function encodeParts(parts: RequestParts): { ok: true; value: string } | { ok: false; reason: string } {
    if (parts.query.trim() === "") return { ok: false, reason: "$.query: what must be shown is JSON in the standard's own terms." };
    const query = safeJsonParse<unknown>(parts.query.trim());
    if (query === null) return { ok: false, reason: "$.query: what must be shown is JSON in the standard's own terms." };
    const age = parts.maxStatusAge.trim();
    const request = {
        holder: parts.holder,
        standard: parts.standard.trim(),
        query,
        issuers: parts.issuers.split("\n").map((line) => line.trim()).filter((line) => line !== ""),
        ...(age !== "" && { maxStatusAge: /^\d+$/.test(age) ? Number(age) : age }),
        ...(parts.circuitKey.trim() !== "" && { circuitKey: parts.circuitKey.trim() }),
    } as PresentationRequestV1;
    try {
        return { ok: true, value: encodePresentationRequest(request) };
    } catch (err) {
        return { ok: false, reason: extractErrorMessage(err, "The parts are not a presentation request.") };
    }
}

const HOLDERS = [
    { value: "seller", label: "The order's seller presents" },
    { value: "buyer", label: "The order's buyer presents" },
] as const;

export function PresentationRequestFieldInput({ value, onChange, testId }: FieldFormatInputProps) {
    const [parts, setParts] = useState<RequestParts>(() => partsOf(value));
    const [refusal, setRefusal] = useState<string | null>(null);

    const set = (key: keyof RequestParts, text: string) => {
        const next = { ...parts, [key]: text };
        setParts(next);
        const encoded = encodeParts(next);
        if (encoded.ok) {
            setRefusal(null);
            onChange(encoded.value);
        } else {
            setRefusal(encoded.reason);
            onChange(undefined);
        }
    };

    return (
        <div className="space-y-2" data-testid={testId}>
            <div className="space-y-1">
                {HOLDERS.map((h) => (
                    <label key={h.value} className="flex items-center gap-2 text-xs text-ink-body cursor-pointer">
                        {/* Raw: a radio, which the Input primitive does not model. */}
                        <input
                            type="radio"
                            name={`${testId}-holder`}
                            checked={parts.holder === h.value}
                            onChange={() => set("holder", h.value)}
                            data-testid={`${testId}-holder-${h.value}`}
                            className="accent-accent"
                        />
                        <span>{h.label}</span>
                    </label>
                ))}
            </div>
            <label className="block text-xs text-ink-muted">
                Standard, by its identifier
                <Input type="text" value={parts.standard} onChange={(e) => set("standard", e.target.value)} className="mt-1 rounded px-2 py-1 text-xs font-mono" data-testid={`${testId}-standard`} />
            </label>
            <label className="block text-xs text-ink-muted">
                What must be shown, in the standard&apos;s own terms (JSON)
                <Textarea rows={4} value={parts.query} onChange={(e) => set("query", e.target.value)} className="mt-1 rounded font-mono text-[11px]" data-testid={`${testId}-query`} />
            </label>
            <label className="block text-xs text-ink-muted">
                Issuers accepted, one per line (none accepts any issuer, and the counterparty judges the one shown)
                <Textarea rows={2} value={parts.issuers} onChange={(e) => set("issuers", e.target.value)} className="mt-1 rounded font-mono text-[11px]" data-testid={`${testId}-issuers`} />
            </label>
            <div className="grid grid-cols-2 gap-2">
                <label className="block text-xs text-ink-muted">
                    Oldest status accepted, in seconds (optional)
                    <Input type="text" inputMode="numeric" value={parts.maxStatusAge} onChange={(e) => set("maxStatusAge", e.target.value)} className="mt-1 rounded px-2 py-1 text-xs" data-testid={`${testId}-max-status-age`} />
                </label>
                <label className="block text-xs text-ink-muted">
                    Circuit key, for a circuit standard (optional)
                    <Input type="text" value={parts.circuitKey} onChange={(e) => set("circuitKey", e.target.value)} className="mt-1 rounded px-2 py-1 text-xs font-mono" data-testid={`${testId}-circuit-key`} />
                </label>
            </div>
            {refusal && (
                <p className="text-xs text-error-fg break-all" role="alert" data-testid={`${testId}-refused`}>
                    {refusal}
                </p>
            )}
        </div>
    );
}
