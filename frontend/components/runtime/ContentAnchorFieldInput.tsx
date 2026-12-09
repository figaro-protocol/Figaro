"use client";

/**
 * ContentAnchorFieldInput — the input component for fields declaring
 * `format: "bytes32-hex"` (a CONTENT ANCHOR: keccak256 of a canonical
 * artifact — e.g. a consent clause's affixed legal document).
 *
 * The ONLY fill path is the AFFIX: pick a file, and keccak256 of its bytes
 * fills the field. There is no paste-hex input — raw hex is used nowhere as
 * a content fill; the anchor is derived from the artifact, never typed.
 *
 * Whether the document is published is read from the dispositions alone
 * (`fieldValueIsWithheld`, `fieldPublication.ts`):
 *   - Public: the file is pinned to IPFS (a counterparty verifies it by
 *     rehashing), the fill lands only after the pin succeeds, and the
 *     locator is emitted on the COMPANION channel under the `"uri"` format.
 *     FieldControl's object branch routes it to the first sibling field
 *     declaring `format: "uri"`; a clause with no such sibling drops it.
 *   - Withheld: the field, a field enclosing it, or the `"uri"` sibling that
 *     would carry the locator is private (or its disposition is unreadable).
 *     Nothing is uploaded and no locator is emitted: only the fingerprint
 *     fills the field, and the document stays with the party. No store of
 *     this frontend keeps the file, so the party keeps it itself.
 *
 * Mounted by FieldControl via the fieldFormatInputs registry — this
 * component knows no clause and no field name.
 */
import { useRef, useState } from "react";
import { keccak256 } from "viem";
import { DEFAULT_IPFS_SERVICE, NO_PUBLISH_TARGET_LINE } from "@/lib/shared/ipfsService";
import { fieldValueIsWithheld } from "@/components/runtime/fieldPublication";
import { PublishTargetNotice } from "@/components/shared/PublishTargetNotice";
import { extractErrorMessage } from "@/lib/shared/errors";
import { Button } from "@/components/ui/Button";
import type { FieldFormatInputProps } from "@/components/runtime/fieldFormatInputs";

export function ContentAnchorFieldInput(props: FieldFormatInputProps) {
    const { value, onChange, testId, onCompanion, companionWithheld } = props;
    const withheld = fieldValueIsWithheld(props) || companionWithheld?.("uri") === true;
    const fileRef = useRef<HTMLInputElement>(null);
    const [affixing, setAffixing] = useState(false);
    const [fileName, setFileName] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    async function affix(file: File) {
        setAffixing(true);
        setError(null);
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const anchor = keccak256(bytes);
            if (withheld) {
                // A private document is never uploaded: the fingerprint
                // alone fills the field, and no locator is emitted.
                onChange(anchor);
                setFileName(file.name);
                return;
            }
            // Public: anchor + pin are ONE act. A hash whose artifact nobody
            // can fetch is not a shared reference, so the fill lands only
            // after the pin succeeds.
            const pinned = await DEFAULT_IPFS_SERVICE.uploadFile(file);
            onChange(anchor);
            onCompanion?.("uri", pinned.uri);
            setFileName(file.name);
        } catch (err) {
            setError(extractErrorMessage(err, "Affixing the document failed."));
        } finally {
            setAffixing(false);
        }
    }

    function clear() {
        onChange(undefined);
        // A withheld fill emitted no locator, so there is none to retract.
        if (!withheld) onCompanion?.("uri", undefined);
        setFileName(null);
        setError(null);
        if (fileRef.current) fileRef.current.value = "";
    }

    return (
        <div className="space-y-1">
            <div className="flex items-center gap-2">
                {/* Raw: a file picker, which the Input primitive does not model. */}
                <input
                    ref={fileRef}
                    type="file"
                    onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void affix(file);
                    }}
                    disabled={affixing}
                    data-testid={`${testId}-affix`}
                    className="text-[11px] text-ink-body file:mr-2 file:rounded file:border file:border-default file:bg-surface file:px-2 file:py-1 file:text-[11px] file:text-ink-body hover:file:border-default-strong"
                />
                {value && (
                    <Button
                        type="button"
                        variant="outline"
                        size="compact"
                        onClick={clear}
                        data-testid={`${testId}-clear`}
                        className="shrink-0 text-[11px] px-2 py-1 rounded border-default text-ink-body hover:bg-paper hover:border-default-strong"
                    >
                        Clear
                    </Button>
                )}
            </div>
            {affixing && (
                <p className="text-[11px] text-ink-muted" data-testid={`${testId}-affixing`}>
                    {withheld ? "Anchoring…" : "Pinning & anchoring…"}
                </p>
            )}
            {withheld && (
                <p className="text-[11px] text-ink-muted" data-testid={`${testId}-withheld`}>
                    The document stays with you and is not published. Only its fingerprint fills the field.
                </p>
            )}
            {value && (
                <p className="text-[11px] font-mono text-ink-muted break-all" data-testid={testId} title={value}>
                    {fileName ? `${fileName} · ` : ""}{value}
                </p>
            )}
            {error === NO_PUBLISH_TARGET_LINE ? (
                <PublishTargetNotice className="text-[11px]" />
            ) : error && (
                <p className="text-[11px] text-error-fg" data-testid={`${testId}-affix-error`}>
                    {error}
                </p>
            )}
        </div>
    );
}
