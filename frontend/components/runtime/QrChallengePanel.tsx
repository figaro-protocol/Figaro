"use client";

/**
 * QrChallengePanel — the surface for the `qr-challenge` interaction
 * standard: order identity over the VISUAL channel at a physical hand-off.
 *
 * One party presents the QR (this order's identity — processId + orderHash,
 * nothing secret: both are public chain data); the counterparty scans it to
 * find or confirm the matching order on their own device. Verification is a
 * local comparison — paste/scan a presented payload and the panel either
 * confirms it identifies THIS order or links to the order it does identify
 * (the search-by-QR affordance).
 *
 * Mounted by the interactionSurfaces registry for any clause declaring
 * `block.runtime.interaction.interface = "qr-challenge"` — this component knows
 * no clause; `clauseKey` is display attribution only.
 */
import { useState } from "react";
import Link from "@/components/shared/Link";
import { truncateHex } from "@/lib/shared/formatHex";
import { hexEqual } from "@/lib/shared/evm";
import { safeJsonParse } from "@/lib/shared/safeJson";
import { useQrCode } from "@/lib/shared/useQrCode";
import { CeremonyPanelFrame } from "@/components/runtime/CeremonyPanelFrame";
import { Textarea } from "@/components/ui/Textarea";
import type { InteractionSurfaceProps } from "@/components/runtime/interactionSurfaces";
import { BODY_LINK } from "@/components/shared/proseLink";

interface QrOrderIdentity {
    processId: string;
    orderHash: string;
}

function encodeIdentity(identity: QrOrderIdentity): string {
    return JSON.stringify(identity);
}

function tryDecodeIdentity(raw: string): QrOrderIdentity | null {
    const parsed = safeJsonParse<Partial<QrOrderIdentity> | null>(raw);
    if (typeof parsed?.processId !== "string" || typeof parsed.orderHash !== "string") return null;
    return { processId: parsed.processId, orderHash: parsed.orderHash };
}

export function QrChallengePanel({ processId, orderHash, clauseKey }: InteractionSurfaceProps) {
    const identity = encodeIdentity({ processId, orderHash });
    const { url: qrDataUrl } = useQrCode(identity, 180);
    const [scanned, setScanned] = useState("");

    const decoded = scanned.trim() ? tryDecodeIdentity(scanned.trim()) : null;
    const matches = decoded !== null
        && hexEqual(decoded.processId, processId)
        && hexEqual(decoded.orderHash, orderHash);

    return (
        <CeremonyPanelFrame testId="interaction-qr-panel" title="Hand-off QR" clauseKey={clauseKey}>
            <p className="text-xs text-ink-body">
                Present this code at the hand-off — the counterparty scans it to pull
                up the matching order on their device. It carries only the order&apos;s
                public identity.
            </p>
            <div className="flex items-start gap-4">
                {qrDataUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                        src={qrDataUrl}
                        alt={`QR identity for order ${truncateHex(orderHash)}`}
                        width={180}
                        height={180}
                        data-testid="interaction-qr-image"
                        className="shrink-0 rounded border border-default"
                    />
                ) : (
                    <div className="h-[180px] w-[180px] shrink-0 rounded border border-default bg-subtle" />
                )}
                <div className="flex-1 min-w-0 space-y-2">
                    <p className="text-[11px] text-ink-muted font-mono break-all" data-testid="interaction-qr-payload">
                        {identity}
                    </p>
                    <label className="block text-xs font-semibold text-ink-body">
                        Scanned a code? Verify it here
                        <Textarea
                            value={scanned}
                            onChange={(e) => setScanned(e.target.value)}
                            rows={2}
                            placeholder='{"processId":"0x…","orderHash":"0x…"}'
                            data-testid="interaction-qr-scan-input"
                            className="mt-1 font-mono text-[11px] px-2 py-1.5 rounded"
                        />
                    </label>
                    {scanned.trim() && decoded === null && (
                        <p className="text-[11px] text-error-fg" data-testid="interaction-qr-invalid">
                            Not a Figaro order QR payload.
                        </p>
                    )}
                    {matches && (
                        <p className="text-xs font-semibold text-success-fg" data-testid="interaction-qr-match">
                            ✓ Matches this order
                        </p>
                    )}
                    {decoded !== null && !matches && (
                        <p className="text-xs text-ink-body" data-testid="interaction-qr-other">
                            Identifies a different order —{" "}
                            <Link
                                href={`/orders/view?process=${decoded.processId}`}
                                className={BODY_LINK}
                                data-testid="interaction-qr-goto"
                            >
                                open {truncateHex(decoded.orderHash)}
                            </Link>
                        </p>
                    )}
                </div>
            </div>
        </CeremonyPanelFrame>
    );
}
