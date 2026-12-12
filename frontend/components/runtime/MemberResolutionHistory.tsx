"use client";

/**
 * MemberResolutionHistory — renders a member's public-graph resolution history:
 * the resolution + coordination history reconstructed from on-chain events
 * (DATA_LAYER.md § "Why the public side is public"). Pure render — the
 * caller supplies the history via useMemberResolutionHistory.
 *
 * Every figure is recomputed from events, never a stored score. A seller
 * with no history renders as "no on-chain history" rather than a fabricated
 * rating — the honest absence of a resolution history is itself the signal.
 */

import type { MemberResolutionIndicators as ResolutionHistory } from "@/lib/registries/memberResolutionHistory";
import { truncateHex } from "@/lib/shared/formatHex";
import { formatBlockTimestamp } from "@/lib/shared/formatTimestamp";
import { tokenFigure } from "@/lib/shared/utils";
import useTokenDecimals from "@/lib/core/useTokenDecimals";

interface Props {
    record: ResolutionHistory | null;
    isLoading: boolean;
}

/** One currency's total in that token's own units, its decimals() read from the chain. */
function CurrencyTotal({ total, currency }: { total: bigint; currency: string }) {
    const { decimals } = useTokenDecimals(currency as `0x${string}`);
    return <span className="tabular-nums">{tokenFigure(total, decimals)}</span>;
}

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
    return (
        <div className="rounded border border-default px-3 py-2">
            <div className="text-lg font-semibold text-ink-primary tabular-nums" data-testid={testId}>{value}</div>
            <div className="text-xs text-ink-muted">{label}</div>
        </div>
    );
}

// lint-allow-duplicate-symbol: the component that renders what useMemberResolutionHistory reads
export function MemberResolutionHistory({ record, isLoading }: Props) {
    if (isLoading) {
        return (
            <p className="text-xs text-ink-muted" data-testid="track-record-loading">
                Reconstructing resolution history from the public graph…
            </p>
        );
    }
    if (!record) return null;

    const sinceLabel = record.operatingSinceTimestamp != null
        ? formatBlockTimestamp(record.operatingSinceTimestamp, { year: "numeric", month: "short" })
        : "—";
    const hasHistory = record.ordersSold > 0 || record.ordersBought > 0;

    return (
        <section className="space-y-3" data-testid="seller-track-record">
            <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-sm font-semibold text-ink-primary">Resolution history</h3>
                <span className="text-xs text-ink-muted">operating since {sinceLabel}</span>
            </div>

            {!hasHistory ? (
                <p className="text-xs text-ink-muted" data-testid="track-record-empty">
                    No committed orders yet — this seller has no on-chain history to show.
                </p>
            ) : (
                <>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        <Stat testId="track-stat-completed" label="processes completed" value={String(record.completedProcesses)} />
                        <Stat testId="track-stat-active" label="processes active" value={String(record.activeProcesses)} />
                        <Stat testId="track-stat-orders-sold" label="orders sold" value={String(record.ordersSold)} />
                        <Stat testId="track-stat-orders-bought" label="orders bought" value={String(record.ordersBought)} />
                        <Stat testId="track-stat-buyers-served" label="buyers served" value={String(record.buyersServed)} />
                        <Stat testId="track-stat-sellers-used" label="sellers used" value={String(record.sellersUsed)} />
                        <Stat testId="track-stat-attestations" label="attestations emitted" value={String(record.attestationsEmitted)} />
                    </div>

                    {record.valueTransacted.length > 0 && (
                        <div className="text-xs text-ink-body" data-testid="track-record-value">
                            <span className="font-semibold">Value transacted as seller: </span>
                            {record.valueTransacted.map((v, i) => (
                                <span key={v.currency}>
                                    {i > 0 ? ", " : ""}
                                    <CurrencyTotal total={v.total} currency={v.currency} />{" "}
                                    <span className="font-mono text-ink-muted">{truncateHex(v.currency)}</span>
                                </span>
                            ))}
                        </div>
                    )}

                    <p className="text-[11px] text-ink-muted leading-snug">
                        Every figure is recomputed from public on-chain events — resolution and
                        coordination history, not a platform score.
                    </p>
                </>
            )}
        </section>
    );
}
