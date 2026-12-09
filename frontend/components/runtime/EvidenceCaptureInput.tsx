"use client";

/**
 * EvidenceCaptureInput — the input component for fields declaring
 * `format: "evidence-capture"` (a runtime witness's evidence pointer, e.g.
 * the proximity clause's stage-1 `evidenceUri`).
 *
 * One responsive surface for browser AND mobile: the capture buttons are the
 * device's OWN capabilities, detected at runtime (`availableCaptures`) —
 * geolocation cross-check everywhere, NFC tap on Android Chrome, BLE
 * sighting on Chromium — never a fixed set. Each capture derives the
 * mechanism-grain artifact (`toPublicEvidence`: the cell, identifier
 * fingerprints blinded per capture, and rawCaptureHash; raw coordinates
 * never leave the device). The full-fidelity raw capture is retained
 * locally, under the connected wallet on this chain (`useWitnessHolder`),
 * for dispute-time revelation. With no wallet connected nothing is
 * captured, since no wallet would hold the raw.
 *
 * Whether the artifact is published is read from the dispositions alone
 * (`fieldValueIsWithheld`, `fieldPublication.ts`):
 *   - Public: the artifact is pinned and its URI fills the field. Purge
 *     unpins it and forgets the raw capture (the same erasure symmetry as
 *     the profile).
 *   - Withheld (private, inside a private field, or unreadable): nothing is
 *     pinned. The field is filled with the artifact's content address,
 *     computed without publishing: the keccak-256 raw-block CID of its
 *     canonical JSON (`witnessContentCid` over `canonicalContentHash`), so
 *     a holder who discloses the raw capture lets anyone recompute the
 *     artifact and check it against the address. A capture the browser
 *     cannot retain fills nothing, since no one could then open the address.
 *     Purge forgets the raw capture; there is no pin to remove.
 *
 * The plain URI input stays alongside: the field is an OPEN pointer (a
 * ranging report from a device daemon, a counterparty co-signature, any
 * artifact) and capture is an affordance, never the only path.
 *
 * Mounted by FieldControl via the fieldFormatInputs registry — this
 * component knows no clause and no field name.
 */
import { useState } from "react";
import { canonicalContentHash } from "@figaro-protocol/sdk";
import { witnessContentCid } from "@figaro-protocol/sdk/derive";
import { DEFAULT_IPFS_SERVICE, NO_PUBLISH_TARGET_LINE } from "@/lib/shared/ipfsService";
import { fieldValueIsWithheld } from "@/components/runtime/fieldPublication";
import { PublishTargetNotice } from "@/components/shared/PublishTargetNotice";
import { extractErrorMessage } from "@/lib/shared/errors";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import {
    availableCaptures,
    captureEvidence,
    CAPTURE_LABELS,
    findRetainedRawCapture,
    forgetRetainedRawCapture,
    retainRawCapture,
    toPublicEvidence,
    type DeviceEvidenceKind,
} from "@/lib/shared/deviceEvidence";
import type { FieldFormatInputProps } from "@/components/runtime/fieldFormatInputs";
import { useWitnessHolder } from "@/lib/core/useWitnessHolder";

export function EvidenceCaptureInput(props: FieldFormatInputProps) {
    const { value, onChange, testId } = props;
    const withheld = fieldValueIsWithheld(props);
    const [capturing, setCapturing] = useState<DeviceEvidenceKind | null>(null);
    const [error, setError] = useState<string | null>(null);
    const holder = useWitnessHolder();
    const kinds = availableCaptures();
    const retained = value ? findRetainedRawCapture(holder, value) : null;

    async function capture(kind: DeviceEvidenceKind) {
        if (!holder) {
            setError("Connect your wallet to capture: the raw capture is kept for the wallet that made it.");
            return;
        }
        setCapturing(kind);
        setError(null);
        try {
            const raw = await captureEvidence(kind);
            const artifact = toPublicEvidence(raw);
            if (withheld) {
                // A private capture is never pinned: its content address is
                // computed from the artifact's canonical bytes, and the raw
                // capture it is derived from stays with the holder.
                const cid = witnessContentCid(canonicalContentHash(artifact));
                const uri = DEFAULT_IPFS_SERVICE.buildURI(cid);
                if (!retainRawCapture(holder, { uri, cid, rawCaptureHash: artifact.rawCaptureHash, raw })) {
                    setError("This browser could not keep the capture. Nothing was filled.");
                    return;
                }
                onChange(uri);
                return;
            }
            const cid = await DEFAULT_IPFS_SERVICE.pinJSON(artifact);
            const uri = DEFAULT_IPFS_SERVICE.buildURI(cid);
            retainRawCapture(holder, { uri, cid, rawCaptureHash: artifact.rawCaptureHash, raw });
            onChange(uri);
        } catch (err) {
            setError(extractErrorMessage(err, "Evidence capture failed."));
        } finally {
            setCapturing(null);
        }
    }

    async function purge() {
        if (!retained) return;
        setError(null);
        try {
            // A withheld capture was never pinned: only the local copy goes.
            if (!withheld) await DEFAULT_IPFS_SERVICE.unpin(retained.cid);
            forgetRetainedRawCapture(holder, retained.uri);
            onChange(undefined);
        } catch (err) {
            setError(extractErrorMessage(err, "Purging the evidence failed."));
        }
    }

    return (
        <div className="space-y-1">
            {kinds.length > 0 && (
                <div className="flex flex-wrap gap-2">
                    {kinds.map((kind) => (
                        <Button
                            key={kind}
                            variant="outline"
                            size="compact"
                            type="button"
                            onClick={() => void capture(kind)}
                            disabled={capturing !== null}
                            data-testid={`${testId}-capture-${kind}`}
                            className="text-[11px] px-2 py-1 rounded border-default text-ink-body hover:bg-paper hover:border-default-strong"
                        >
                            {capturing === kind ? "Capturing…" : CAPTURE_LABELS[kind]}
                        </Button>
                    ))}
                </div>
            )}
            <Input
                type="text"
                value={value}
                onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
                placeholder="Evidence URI — capture above, or paste any artifact locator"
                data-testid={testId}
                className="rounded px-2 py-1.5 text-[12px] font-mono focus-visible:border-transparent"
            />
            {retained && (
                <Button
                    type="button"
                    variant="outline"
                    size="compact"
                    onClick={() => void purge()}
                    data-testid={`${testId}-capture-purge`}
                    className="text-[11px] px-2 py-1 rounded border-default text-ink-muted hover:bg-paper hover:border-error hover:text-error-fg"
                >
                    {withheld ? "Remove this capture" : "Unpin + purge this capture"}
                </Button>
            )}
            {withheld && (
                <p className="text-[11px] text-ink-muted" data-testid={`${testId}-withheld`}>
                    A capture stays with you and is not published. The field holds its content address only.
                </p>
            )}
            {error === NO_PUBLISH_TARGET_LINE ? (
                <PublishTargetNotice className="text-[11px]" />
            ) : error && (
                <p className="text-[11px] text-error-fg" data-testid={`${testId}-capture-error`}>
                    {error}
                </p>
            )}
        </div>
    );
}
