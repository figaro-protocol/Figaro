"use client";

/**
 * DownloadAuditBundleButton — client-side trigger for Phase D PDF generation.
 *
 * On click: build a process-design-scoped audit-bundle PDF (via `buildAuditBundlePdfBlob`)
 * and trigger a browser download. No server round-trip; the file is built in
 * the browser. It is the party's own file: each agreement carries the private
 * clauses the connected wallet keeps (`readHeldAgreement`) and its held
 * private attestation content, and the file marks each private clause and
 * attestation as private. The line above the button tells the party so
 * before the download. The file pinned in public is another form
 * (`forPublicPin`, `RecoursePanel`), which withholds every private clause.
 */
import { useChainId } from "wagmi";
import type { Order } from "@/lib/core/store";
import { buildAuditBundlePdfBlob } from "@/lib/data/audit/auditBundlePdf";
import { useAgreementsOfOrders } from "@/hooks/useProcessAgreements";
import { useWitnessHolder } from "@/lib/core/useWitnessHolder";
import { useBusyAction } from "@/lib/shared/useBusyAction";
import { saveBlob } from "@/lib/shared/download";
import { Button } from "@/components/ui/Button";

interface DownloadAuditBundleButtonProps {
    processId: string;
    orders: readonly Order[];
}

export function DownloadAuditBundleButton({ processId, orders }: DownloadAuditBundleButtonProps) {
    const chainId = useChainId();
    const holder = useWitnessHolder();
    const agreements = useAgreementsOfOrders(orders);
    const { busy, error, run } = useBusyAction();

    const disabled = busy || orders.length === 0;

    return (
        <div className="flex flex-col gap-2" data-testid="download-audit-bundle">
            <p className="text-[11px] text-ink-muted" data-testid="download-audit-bundle-private-note">
                This file holds the private content you keep, and it is yours to disclose.
            </p>
            <Button
                type="button"
                variant={disabled ? "secondary" : "default"}
                size="compact"
                onClick={() => run("PDF generation failed.", async () => {
                    const blob = await buildAuditBundlePdfBlob(processId, orders, chainId, agreements, { holder });
                    saveBlob(blob, `audit-bundle-${processId.slice(0, 10)}.pdf`);
                })}
                disabled={disabled}
                className={`py-1.5 rounded ${disabled ? "text-ink-faint cursor-not-allowed disabled:opacity-100" : ""}`}
                data-testid="download-audit-bundle-button"
            >
                {busy ? "Building bundle…" : "Download audit bundle (PDF)"}
            </Button>
            {error && (
                <p className="text-[11px] text-error-fg" data-testid="download-audit-bundle-error">
                    {error}
                </p>
            )}
        </div>
    );
}
