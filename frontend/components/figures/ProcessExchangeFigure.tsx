import { calculateBonds, calculateResolution } from "@figaro-protocol/sdk";
import type { BaseFigureProps } from "@/components/figures/BaseFigureProps";
import { ArrowMarker } from "@/components/figures/ArrowMarker";
import { paymentWavePath } from "@/components/figures/BuyerSellerExchangeFigure";
import { FigureFrame } from "@/components/figures/FigureFrame";

export interface ProcessExchangeFigureProps extends BaseFigureProps {
    /** The payment of each order of the process, in the order the orders are
     *  committed, in whole token units. */
    payments?: bigint[];
}

/**
 * One buyer and the sellers of one process, in the presentation of
 * `BuyerSellerExchangeFigure`: each party is two straight branches meeting at
 * a vertex, the upper what it locks before the trade and the lower what comes
 * back after the buyer closes, and each payment is a wavy line from the buyer
 * to one seller. The buyer has one vertex for each order, joined by one line,
 * since it is a party to every order and closes them all at once.
 *
 * Every number is the SDK's arithmetic (`calculateBonds`,
 * `calculateResolution`, `sdk/src/bonds.ts`), never this file's. A seller
 * locks twice the running total at its order, so a later seller locks more
 * (`_pullExact`, `src/core/kernel/FigaroCore.sol:201-202`); at the closing
 * each seller receives its bond and its payment, and the buyer its bonds less
 * the payments (`FigaroCore.sol:278-282`).
 */
export function ProcessExchangeFigure({
    payments = [100n, 50n, 30n],
    idPrefix = "process-exchange",
    className,
    svgProps,
}: ProcessExchangeFigureProps) {
    const orders: { runningTotal: bigint; sellerBond: bigint; sellerPayout: bigint; netTransfer: bigint; buyerBond: bigint; buyerPayout: bigint }[] = [];
    for (const payment of payments) {
        const runningTotal = (orders.at(-1)?.runningTotal ?? 0n) + payment;
        const { buyerBond, sellerBond } = calculateBonds(runningTotal, payment);
        const { buyerPayout, sellerPayout, netTransfer } = calculateResolution(payment, sellerBond, buyerBond);
        orders.push({ runningTotal, sellerBond, sellerPayout, netTransfer, buyerBond, buyerPayout });
    }
    const buyerLocks = orders.reduce((sum, o) => sum + o.buyerBond, 0n);
    const buyerBack = orders.reduce((sum, o) => sum + o.buyerPayout, 0n);

    const arrowId = `${idPrefix}-arrow`;
    const payArrowId = `${idPrefix}-pay-arrow`;

    // Geometry, on the figures' 400-unit width: one row for each order.
    const xBuyer = 70;
    const vBuyer = 145;
    const vSeller = 240;
    const xSeller = 298;
    const xLabel = 302;
    const rowTop = 110;
    const rowGap = 126;
    const reach = 36;
    const rowY = (i: number) => rowTop + i * rowGap;
    const yFirst = rowY(0);
    const yLast = rowY(orders.length - 1);
    const yTop = 62;
    const yBottom = yLast + 48;
    const height = yBottom + 44;

    const desc =
        `One buyer on the left and ${orders.length} sellers on the right, one row for each order. ` +
        `Before the trade the buyer locks ${buyerLocks}, twice each payment. ` +
        orders
            .map(
                (o, i) =>
                    `Seller ${i + 1} locks ${o.sellerBond}, twice the running total of ${o.runningTotal}; the buyer pays it ${o.netTransfer}; after the buyer closes it gets ${o.sellerPayout} back.`,
            )
            .join(" ") +
        ` After the buyer closes, the buyer gets ${buyerBack} back, its bonds less the payments.`;

    return (
        <FigureFrame
            idPrefix={idPrefix}
            className={className}
            svgProps={svgProps}
            viewBox={`0 0 400 ${height}`}
            title="One process with several sellers: the buyer pays each seller directly, at one closing"
            desc={desc}
        >
            <defs>
                <ArrowMarker id={arrowId} />
                <marker id={payArrowId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                    <path d="M0,0 L10,5 L0,10 z" className="fill-ink-heading" />
                </marker>
            </defs>

            {/* ── The buyer: what it locks, one vertex for each order, what comes back ── */}
            <text x={xBuyer} y="16" fontSize="13" fontWeight="600" textAnchor="middle" className="fill-ink-primary">Buyer</text>
            <text x={xBuyer} y="36" fontSize="12" fontWeight="600" textAnchor="middle" className="fill-ink-primary">locks {buyerLocks.toString()}</text>
            <text x={xBuyer} y="50" fontSize="10" textAnchor="middle" className="fill-ink-muted">2 × each payment</text>
            <text x={(vBuyer + vSeller) / 2} y="50" fontSize="10" textAnchor="middle" className="fill-ink-muted">Before the trade</text>

            <line x1={xBuyer} y1={yTop} x2={(xBuyer + vBuyer) / 2} y2={(yTop + yFirst) / 2} strokeWidth="1.5" className="stroke-ink-muted" markerEnd={`url(#${arrowId})`} />
            <line x1={(xBuyer + vBuyer) / 2} y1={(yTop + yFirst) / 2} x2={vBuyer} y2={yFirst} strokeWidth="1.5" className="stroke-ink-muted" />
            <line x1={vBuyer} y1={yFirst} x2={vBuyer} y2={yLast} strokeWidth="1.5" className="stroke-ink-muted" />
            <line x1={vBuyer} y1={yLast} x2={xBuyer} y2={yBottom} strokeWidth="1.5" className="stroke-ink-muted" markerEnd={`url(#${arrowId})`} />

            <text x={(vBuyer + vSeller) / 2} y={yBottom + 2} fontSize="10" textAnchor="middle" className="fill-ink-muted">After the buyer closes</text>
            <text x={xBuyer} y={yBottom + 20} fontSize="12" fontWeight="600" textAnchor="middle" className="fill-ink-primary">gets {buyerBack.toString()} back</text>
            <text x={xBuyer} y={yBottom + 34} fontSize="10" textAnchor="middle" className="fill-ink-muted">its bonds, less the payments</text>

            {/* ── Each order: the payment, and its seller's two branches ── */}
            {orders.map((o, i) => {
                const y = rowY(i);
                return (
                    <g key={i}>
                        <path d={paymentWavePath(vBuyer, vSeller, y)} fill="none" strokeWidth="2.5" className="stroke-ink-heading" markerEnd={`url(#${payArrowId})`} />
                        <text x={(vBuyer + vSeller) / 2} y={y - 14} fontSize="14" fontWeight="600" textAnchor="middle" className="fill-ink-heading">pays {o.netTransfer.toString()}</text>

                        <line x1={xSeller} y1={y - reach} x2={(xSeller + vSeller) / 2} y2={y - reach / 2} strokeWidth="1.5" className="stroke-ink-muted" markerEnd={`url(#${arrowId})`} />
                        <line x1={(xSeller + vSeller) / 2} y1={y - reach / 2} x2={vSeller} y2={y} strokeWidth="1.5" className="stroke-ink-muted" />
                        <line x1={vSeller} y1={y} x2={xSeller} y2={y + reach} strokeWidth="1.5" className="stroke-ink-muted" markerEnd={`url(#${arrowId})`} />

                        <text x={xLabel} y={y - reach - 4} fontSize="12" fontWeight="600" className="fill-ink-primary">locks {o.sellerBond.toString()}</text>
                        <text x={xLabel} y={y - reach + 9} fontSize="10" className="fill-ink-muted">2 × {o.runningTotal.toString()}</text>
                        <text x={xLabel - 6} y={y + 4} fontSize="11" fontWeight="600" className="fill-ink-primary">Seller {i + 1}</text>
                        <text x={xLabel} y={y + reach + 12} fontSize="12" fontWeight="600" className="fill-ink-primary">gets {o.sellerPayout.toString()} back</text>

                        <circle cx={vBuyer} cy={y} r="4" className="fill-ink-primary" />
                        <circle cx={vSeller} cy={y} r="4" className="fill-ink-primary" />
                    </g>
                );
            })}
        </FigureFrame>
    );
}
