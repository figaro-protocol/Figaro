"use client";

/**
 * ContentDeliveryPanel — the surface for the `ecdh-content` interaction
 * standard: the counterparty-private content ceremony on an order whose
 * clause commits a digital hand-off (the declaring clause's
 * `encrypted-transfer` mode; its other modes — repository-grant,
 * public-release — need no ceremony and run through the witness
 * form alone).
 *
 * SYMMETRIC over one order edge, like the address ceremony: either party
 * may REQUEST (ephemeral pubkey over the coordination channel) and either
 * may ANSWER (the artifact, ECDH-encrypted to the counterparty). The
 * answering party files the attestation its spec marks (`block.runtime.contentDigest`) with the artifact's
 * keccak256 — the completion evidence, merkle-bound to the agreement — and
 * the receiver verifies by REHASHING what it decrypted against that
 * on-chain anchor. The chain never learns the bytes. Where the stage-1 set
 * is private, the anchor is the fingerprint of the hash and a blinding
 * value the envelope carries, and the receiver keeps the rebuilt content
 * once the anchor is verified (`keepVerifiedCompletionEvidence`).
 *
 * The channel subscription, authentication contract, and anchor polling
 * live in `useCeremonyChannel`; this panel owns the artifact codec (the
 * evidence shape the spec marks) and the JSX.
 *
 * Mounted by the interactionSurfaces registry — this component knows no
 * clause; `clauseKey` identifies the declaring clause for the attestation
 * and the title, never a dispatch.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
    CONTENT_DELIVERY_MAX_BYTES,
    completionEvidenceAnchor,
    contentCeremonyId,
    contentDigestOf,
    contentHashOfBytes,
    decryptContentDelivery,
    keepVerifiedCompletionEvidence,
    prepareCompletionEvidence,
    requestContentDelivery,
    sendContentDelivery,
    type DeliveredContent,
} from "@/lib/data/handoff/contentDelivery";
import { useCeremonyPanel } from "@/lib/data/handoff/useCeremonyChannel";
import { getClauseSpec } from "@/lib/shared/clauseSpecSource";
import { useWitnessHolder } from "@/lib/core/useWitnessHolder";
import { saveBlob } from "@/lib/shared/download";
import { Button } from "@/components/ui/Button";
import { CeremonyBatchPathLine, CeremonyPanelFrame, CeremonyRequestButton } from "@/components/runtime/CeremonyPanelFrame";
import type { InteractionSurfaceProps } from "@/components/runtime/interactionSurfaces";

export function ContentDeliveryPanel({ orderHash, clauseKey, buyer, seller, path }: InteractionSurfaceProps) {
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const ceremonyId = contentCeremonyId(orderHash);
    const [sent, setSent] = useState<`0x${string}` | null>(null);

    // Rebuild the marked evidence from what was decrypted (the rehash,
    // and a private set's blinding value from the sealed envelope); the
    // event binds contentRef = keccak(content), filed by the sender under
    // this clause at the completion stage. Null where the spec is not
    // loaded or a private set's value did not arrive: no verdict.
    const expectedAnchor = useCallback(
        (delivered: DeliveredContent, _blobB64: string, sender: string) => {
            const spec = getClauseSpec(clauseKey);
            const digest = spec ? contentDigestOf(spec) : undefined;
            const contentRef = spec ? completionEvidenceAnchor(spec, delivered) : null;
            return contentRef && digest ? { contentRef, clauseId: clauseKey, stage: digest.stage, attester: sender } : null;
        },
        [clauseKey],
    );

    // Both parties send ECDH pubkeys on the derived content-ceremony id.
    const {
        role, channel, peerPubKey, requested, requestedHere, received, anchored, busy, error, handleRequest, deliver, waitingLabel, requestLabel,
    } = useCeremonyPanel<DeliveredContent>({
        ceremonyId, orderHash, path, buyer, seller, decryptBlob: decryptContentDelivery, expectedAnchor,
        request: requestContentDelivery,
        // The buyer asks for the deliverable, a seller may ask for source
        // materials the same way.
        requestLabels: { buyer: "Request the deliverable", seller: "Request counterparty content" },
    });

    // Once the chain holds the sender's anchor for what was decrypted, the
    // receiver keeps a private set's rebuilt content as its copy of the
    // sender's filing, so its audit page and evidence file read it.
    const holder = useWitnessHolder();
    useEffect(() => {
        if (anchored !== "verified" || !received) return;
        const spec = getClauseSpec(clauseKey);
        if (spec) keepVerifiedCompletionEvidence(holder, spec, { orderHash, clauseId: clauseKey }, received);
    }, [anchored, received, holder, clauseKey, orderHash]);

    const handleSend = useCallback(async (file: File) => {
        const contentHash = await deliver("Delivering the content failed.", async (ctx) => {
            const bytes = new Uint8Array(await file.arrayBuffer());
            // The completion evidence the spec marks, prepared before the
            // send so a private set's blinding value travels sealed in the
            // envelope; the coordinator merkle-binds the content, and the
            // submitter keeps a private set's content before sending, as
            // for every filing.
            const spec = getClauseSpec(clauseKey);
            if (!spec) throw new Error(`Clause spec not loaded: ${clauseKey}`);
            const evidence = prepareCompletionEvidence(spec, contentHashOfBytes(bytes));
            if (!evidence) throw new Error("The clause's spec marks no field for the delivered content's hash.");
            const { contentHash } = await sendContentDelivery(ctx.channel, {
                myAddress: ctx.address, recipientAddress: ctx.counterparty, orderId: orderHash,
                recipientPubKeyHex: ctx.peerPubKey,
                artifact: { name: file.name, mediaType: file.type || "application/octet-stream", bytes },
                signAuth: ctx.signAuth,
                blinding: evidence.blinding,
            });
            return {
                attestation: {
                    clauseId: clauseKey,
                    stage: evidence.stage,
                    content: evidence.content,
                    anchorFailureMessage: "Anchoring the completion evidence failed",
                },
                result: contentHash as `0x${string}`,
            };
        });
        if (contentHash) setSent(contentHash);
    }, [deliver, orderHash, clauseKey]);

    const handleDownload = useCallback(() => {
        if (!received) return;
        saveBlob(new Blob([received.bytes as BlobPart], { type: received.mediaType }), received.name);
    }, [received]);

    if (!role) return null;

    return (
        <CeremonyPanelFrame testId="interaction-content-panel" title="Content delivery (private)" clauseKey={clauseKey}>
            <p className="text-xs text-ink-body">
                The artifact travels encrypted to this order&apos;s counterparty alone;
                a fingerprint of its keccak256 anchors on-chain as the completion
                evidence. The chain never learns the bytes.
            </p>

            {/* Ask for the counterparty's content. */}
            {!received && (
                <CeremonyRequestButton
                    label={requestLabel} waitingLabel={waitingLabel} requested={requested} requestedHere={requestedHere} busy={busy}
                    ready={!!channel} onRequest={handleRequest} testId="interaction-content-request"
                />
            )}

            {/* The decrypted deliverable + the anchor verdict. */}
            {received && (
                <div className="space-y-1" data-testid="interaction-content-received">
                    <p className="text-sm font-semibold text-ink-primary">{received.name}</p>
                    <p className="text-xs text-ink-body">
                        {received.mediaType} · {received.bytes.length.toLocaleString()} bytes
                    </p>
                    <p className="text-[11px] font-mono text-ink-muted break-all" data-testid="interaction-content-hash">
                        {received.contentHash}
                    </p>
                    {anchored === "verified" && (
                        <p className="text-xs font-semibold text-success-fg" data-testid="interaction-content-verified">
                            ✓ Rehash matches the on-chain completion evidence
                        </p>
                    )}
                    {anchored === "missing" && (
                        <p className="text-xs text-warning-fg" data-testid="interaction-content-unanchored">
                            No on-chain completion evidence found for this artifact yet.
                        </p>
                    )}
                    <Button
                        type="button"
                        size="compact"
                        onClick={handleDownload}
                        data-testid="interaction-content-download"
                        className="py-1.5 rounded"
                    >
                        Save the artifact
                    </Button>
                </div>
            )}

            {/* Deliver MY artifact once the counterparty's key is known. */}
            {/* The send files its anchor through the attestation
                coordinator, which does not know an order on the batch path:
                no send is offered for one. */}
            {peerPubKey && !sent && path !== "batch" && (
                <div className="space-y-2 border-t border-default pt-3">
                    <p className="text-xs text-ink-body">
                        Deliver the artifact ({Math.round(CONTENT_DELIVERY_MAX_BYTES / 1024)} KiB max —
                        larger deliverables use the repository-grant or public-release mode).
                        It is encrypted to this order&apos;s counterparty; only a fingerprint
                        of its keccak256 goes on-chain.
                    </p>
                    {/* Raw: a file picker, which the Input primitive does not model. */}
                    <input
                        ref={fileInputRef}
                        type="file"
                        disabled={busy}
                        onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) void handleSend(file);
                        }}
                        data-testid="interaction-content-file"
                        className="block w-full text-xs text-ink-body file:mr-2 file:rounded file:border file:border-default file:bg-surface file:px-3 file:py-1.5 file:text-xs file:text-ink-body hover:file:border-default-strong"
                    />
                    {busy && <p className="text-xs text-ink-muted">Encrypting + anchoring…</p>}
                </div>
            )}
            {path === "batch" && <CeremonyBatchPathLine testId="interaction-content-batch-path" />}
            {!peerPubKey && !sent && !requested && !received && (
                <p className="text-[11px] text-ink-muted" data-testid="interaction-content-waiting">
                    Once either side requests, the other can deliver — encrypted to this
                    order alone.
                </p>
            )}
            {sent && (
                <p className="text-xs font-semibold text-success-fg" data-testid="interaction-content-sent">
                    ✓ Delivered privately — completion evidence anchored on-chain
                </p>
            )}

            {error && <p className="text-xs text-error-fg" data-testid="interaction-content-error">{error}</p>}
        </CeremonyPanelFrame>
    );
}
