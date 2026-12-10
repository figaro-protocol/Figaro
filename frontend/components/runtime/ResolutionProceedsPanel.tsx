"use client";

import { useAccount } from "wagmi";
import { tokenFigure } from "@/lib/shared/utils";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import { useTokenSymbol } from "@/hooks/useTokenSymbol";
import { truncateHex } from "@/lib/shared/formatHex";

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
    /** The resolved order hash that generated the proceeds. */
    sourceOrderId: string;
    /** The ERC-20 token address for this order. */
    currency: `0x${string}`;
    /** Whether the connected wallet is the seller of this order. */
    isSeller: boolean;
    /** Payment that resolved (moved buyer→seller) at resolution. */
    payment: bigint;
    /** What resolution refunds the connected wallet: a seller's bond whole, a buyer's bond less the payment it carried. */
    bondReturned: bigint;
}

/**
 * ResolutionProceedsPanel
 *
 * The live FigaroCore has no internal ledger — resolveProcess transfers tokens directly.
 * The Core takes nothing; no router/cascade certification. This panel shows the human what
 * resolution moved: the payment (sent or received) and the refund of their bond, a
 * seller's whole and a buyer's less the payment. The amounts are read from the protocol-derived process model — the same
 * 2×payment / 2×cumulative-value bond FigaroCore locked and refunded.
 *
 * Core surface, NOT a clause surface. Resolution is FigaroCore's own proceeds —
 * clause-less by construction — so this mounts by symbol on the process-detail
 * page, a peer of CapabilityRail and the timeline. It is deliberately NOT a
 * candidate for the declared-semantic component registries (fieldFormatInputs /
 * interactionSurfaces / rateQuantitySources): those key on a semantic the clause
 * SPEC declares, and there is no clause here to key on. "Re-homing" it under a
 * registry would build a one-tenant registry for a permanent FigaroCore singleton —
 * ceremony that buys none of the open-world composition the registries exist for.
 */
export function ResolutionProceedsPanel({
    sourceOrderId,
    currency,
    isSeller,
    payment,
    bondReturned,
}: Props) {
    const { address } = useAccount();
    const { decimals } = useTokenDecimals(currency);
    const { data: symbol } = useTokenSymbol(currency);

    if (!address) return null;

    const fmt = (v: bigint) => `${tokenFigure(v, decimals)}${symbol ? ` ${symbol}` : ""}`;

    return (
        <div
            className="mt-3 border border-default rounded-lg p-4 bg-subtle space-y-3"
            data-testid="resolution-proceeds"
        >
            <p className="text-xs font-semibold text-ink-muted">
                Resolved
            </p>
            <dl className="text-sm text-ink-body space-y-1">
                <div className="flex justify-between gap-4">
                    <dt>{isSeller ? "Payment received" : "Payment sent"}</dt>
                    <dd className="font-medium text-ink-primary" data-testid="resolution-payment">
                        {fmt(payment)}
                    </dd>
                </div>
                <div className="flex justify-between gap-4">
                    <dt>Bond refunded to your wallet</dt>
                    <dd className="font-medium text-ink-primary" data-testid="resolution-bond-returned">
                        {fmt(bondReturned)}
                    </dd>
                </div>
            </dl>
            <p className="text-xs text-ink-muted">
                The process resolved as guaranteed — your bond is back in your wallet.
            </p>
            <p className="text-xs text-ink-muted font-mono truncate" title={sourceOrderId}>
                Order: {truncateHex(sourceOrderId, { head: 14, tail: 8 })}
            </p>
        </div>
    );
}
