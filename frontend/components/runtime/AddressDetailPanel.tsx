"use client";

/**
 * AddressDetailPanel — the surface for the `ecdh-address` interaction
 * standard: the private-address ceremony on an order whose clause commits
 * public geohashes (the geolocation clause declares this interaction).
 *
 * SYMMETRIC over one order edge (FigaroCore star shape routes the secrets:
 * this order's buyer↔seller ARE the two parties who need the detail).
 * Either party may REQUEST (ephemeral pubkey over the coordination channel)
 * and either may ANSWER (the addressee block — name, street, floor/door,
 * delivery instructions, notify-party lines, handling marks —
 * ECDH-encrypted to the counterparty and hash-anchored
 * on-chain as that party's attestation on the declaring clause's leaf;
 * tamper-evidence, corrections supersede). The courier requests the buyer's
 * drop-off door; in a private transaction the buyer requests the seller's
 * precise pickup point the same way. The chain never learns the plaintext.
 *
 * The channel subscription, authentication contract, and anchor polling
 * live in `useCeremonyChannel`; this panel owns the addressee-block codec
 * and the JSX.
 *
 * Mounted by the interactionSurfaces registry — this component knows no
 * clause; `clauseKey` identifies the declaring clause for the anchor and
 * the title, never a dispatch.
 */
import { useCallback, useState } from "react";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import {
    addressDetailAnchorRef,
    addressDetailBlobHash,
    decryptAddressDetail,
    requestAddressDetail,
    sendAddressDetail,
    type AddresseeBlock,
} from "@/lib/data/handoff/addressDetail";
import { useCeremonyPanel } from "@/lib/data/handoff/useCeremonyChannel";
import { CeremonyBatchPathLine, CeremonyPanelFrame, CeremonyRequestButton } from "@/components/runtime/CeremonyPanelFrame";
import type { InteractionSurfaceProps } from "@/components/runtime/interactionSurfaces";

/** The stage the address detail's anchor is filed at, and read back at. */
const ADDRESS_DETAIL_STAGE = 0;

export function AddressDetailPanel({ orderHash, clauseKey, buyer, seller, path }: InteractionSurfaceProps) {
    const [sent, setSent] = useState(false);
    const [form, setForm] = useState<AddresseeBlock>({
        name: "", street: "", unit: "", instructions: "",
        notifyName: "", notifyContact: "", handling: "",
    });

    // The anchor is keccak of the anchored blob hash — hash-only, the
    // chain never carries the ciphertext — filed by the sender under this
    // clause at stage 0, where `handleSend` files it.
    const expectedAnchor = useCallback(
        (_decrypted: AddresseeBlock, blobB64: string, sender: string) =>
            ({ contentRef: addressDetailAnchorRef(blobB64), clauseId: clauseKey, stage: ADDRESS_DETAIL_STAGE, attester: sender }),
        [clauseKey],
    );

    // Both parties send ECDH pubkeys on the order id itself.
    const {
        role, channel, peerPubKey, requested, requestedHere, received: detail, anchored, busy, error, handleRequest, deliver, waitingLabel, requestLabel,
    } = useCeremonyPanel<AddresseeBlock>({
        ceremonyId: orderHash, orderHash, path, buyer, seller, decryptBlob: decryptAddressDetail, expectedAnchor,
        request: requestAddressDetail,
        // What I ask for differs by seat, the ceremony does not.
        requestLabels: { seller: "Request delivery address", buyer: "Request pickup address" },
    });

    const handleSend = useCallback(async () => {
        const done = await deliver("Sending the address failed.", async (ctx) => {
            const block: AddresseeBlock = {
                name: form.name.trim(),
                street: form.street.trim(),
                ...(form.unit?.trim() ? { unit: form.unit.trim() } : {}),
                ...(form.instructions?.trim() ? { instructions: form.instructions.trim() } : {}),
                ...(form.notifyName?.trim() ? { notifyName: form.notifyName.trim() } : {}),
                ...(form.notifyContact?.trim() ? { notifyContact: form.notifyContact.trim() } : {}),
                ...(form.handling?.trim() ? { handling: form.handling.trim() } : {}),
            };
            const { blobB64 } = await sendAddressDetail(ctx.channel, {
                myAddress: ctx.address, recipientAddress: ctx.counterparty, orderId: orderHash,
                recipientPubKeyHex: ctx.peerPubKey, block, signAuth: ctx.signAuth,
            });
            // Anchor keccak256(blob) on-chain AS the attestation content —
            // hash-only, so the ciphertext never reaches calldata and stays
            // deletable on the channel; the coordinator merkle-binds the
            // clause and hash-binds the content.
            return {
                attestation: {
                    clauseId: clauseKey,
                    stage: ADDRESS_DETAIL_STAGE,
                    content: addressDetailBlobHash(blobB64),
                    anchorFailureMessage: "Anchoring the address detail failed",
                },
                result: true,
            };
        });
        if (done) setSent(true);
    }, [deliver, form, orderHash, clauseKey]);

    if (!role) return null;

    return (
        <CeremonyPanelFrame testId="interaction-address-panel" title="Address detail (private)" clauseKey={clauseKey}>
            <p className="text-xs text-ink-body">
                The agreement commits the geohash cells; door-level detail is shared
                privately here, encrypted to this order&apos;s counterparty alone, its
                fingerprint anchored on-chain.
            </p>

            {/* Ask for the counterparty's detail. */}
            {!detail && (
                <CeremonyRequestButton
                    label={requestLabel} waitingLabel={waitingLabel} requested={requested} requestedHere={requestedHere} busy={busy}
                    ready={!!channel} onRequest={handleRequest} testId="interaction-address-request"
                />
            )}

            {/* The counterparty's decrypted detail + the anchor verdict. */}
            {detail && (
                <div className="space-y-1" data-testid="interaction-address-detail">
                    <p className="text-sm font-semibold text-ink-primary">{detail.name}</p>
                    <p className="text-sm text-ink-primary">{detail.street}</p>
                    {detail.unit && <p className="text-xs text-ink-body">{detail.unit}</p>}
                    {detail.instructions && (
                        <p className="text-xs text-ink-muted italic">{detail.instructions}</p>
                    )}
                    {detail.handling && (
                        <p className="text-xs font-semibold text-warning-fg" data-testid="interaction-address-detail-handling">
                            ⚠ {detail.handling}
                        </p>
                    )}
                    {detail.notifyName && (
                        <p className="text-xs text-ink-body" data-testid="interaction-address-detail-notify">
                            Notify on arrival: {detail.notifyName}
                            {detail.notifyContact ? ` — ${detail.notifyContact}` : ""}
                        </p>
                    )}
                    {anchored === "verified" && (
                        <p className="text-xs font-semibold text-success-fg" data-testid="interaction-address-verified">
                            ✓ Matches the on-chain anchor
                        </p>
                    )}
                    {anchored === "missing" && (
                        <p className="text-xs text-warning-fg" data-testid="interaction-address-unanchored">
                            No on-chain anchor found for this detail yet.
                        </p>
                    )}
                </div>
            )}

            {/* Share MY detail once the counterparty's key is known. */}
            {/* The send files its anchor through the attestation
                coordinator, which does not know an order on the batch path:
                no send is offered for one. */}
            {peerPubKey && !sent && path !== "batch" && (
                <div className="space-y-2 border-t border-default pt-3">
                    <p className="text-xs text-ink-body">
                        Share your door-level detail. It is encrypted to this order&apos;s
                        counterparty; only its fingerprint goes on-chain.
                    </p>
                    {([
                        ["name", "Addressee name", form.name],
                        ["street", "Street address", form.street],
                        ["unit", "Floor / door (optional)", form.unit ?? ""],
                        ["instructions", "Delivery instructions (optional)", form.instructions ?? ""],
                        ["handling", "Special handling (optional)", form.handling ?? ""],
                        ["notifyName", "Notify on arrival (optional)", form.notifyName ?? ""],
                        ["notifyContact", "Notify contact (optional)", form.notifyContact ?? ""],
                    ] as const).map(([key, label, value]) => (
                        <label key={key} className="block text-xs font-semibold text-ink-body">
                            {label}
                            <Input
                                type="text"
                                value={value}
                                onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                                data-testid={`interaction-address-${key}`}
                                className="mt-1 text-xs px-2 py-1.5 rounded"
                            />
                        </label>
                    ))}
                    <Button
                        type="button"
                        size="compact"
                        onClick={() => void handleSend()}
                        disabled={busy || !form.name.trim() || !form.street.trim()}
                        data-testid="interaction-address-send"
                        className="py-1.5 rounded"
                    >
                        {busy ? "Encrypting + anchoring…" : "Send privately"}
                    </Button>
                </div>
            )}
            {path === "batch" && <CeremonyBatchPathLine testId="interaction-address-batch-path" />}
            {!peerPubKey && !sent && !requested && !detail && (
                <p className="text-[11px] text-ink-muted" data-testid="interaction-address-waiting">
                    Once either side requests, the other can share — encrypted to this
                    order alone.
                </p>
            )}
            {sent && (
                <p className="text-xs font-semibold text-success-fg" data-testid="interaction-address-sent">
                    ✓ Shared privately — fingerprint anchored on-chain
                </p>
            )}

            {error && <p className="text-xs text-error-fg" data-testid="interaction-address-error">{error}</p>}
        </CeremonyPanelFrame>
    );
}
