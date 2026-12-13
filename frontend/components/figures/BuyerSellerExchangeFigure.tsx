import { calculateBonds, calculateResolution } from "@figaro-protocol/sdk";
import type { BaseFigureProps } from "@/components/figures/BaseFigureProps";
import { ArrowMarker } from "@/components/figures/ArrowMarker";
import { FigureFrame } from "@/components/figures/FigureFrame";

export interface BuyerSellerExchangeFigureProps extends BaseFigureProps {
    /** `closed`: the buyer has closed and everyone is paid. `open`: someone
     *  stalls, the buyer has not closed, and every bond stays locked. */
    state: "closed" | "open";
    /** The payment of the one order drawn, in whole token units. */
    payment?: bigint;
}

/**
 * The payment's line between a buyer's vertex and a seller's: a wave from one
 * towards the other, then a short run into the arrowhead. Shared by every
 * figure of this family so a payment is drawn the same way in each.
 */
export function paymentWavePath(xFrom: number, xTo: number, y: number): string {
    const waveStart = xFrom + 6;
    const waves = 8;
    const waveW = 10;
    return (
        `M ${waveStart} ${y} ` +
        Array.from({ length: waves }, (_, i) => `q ${waveW / 2} ${i % 2 === 0 ? -7 : 7} ${waveW} 0`).join(" ") +
        ` l ${xTo - 6 - (waveStart + waves * waveW)} 0`
    );
}

/**
 * One buyer and one seller of one order, drawn as two vertices joined by
 * the payment. Each party is two straight branches meeting at its vertex:
 * the upper branch is what it locks before the trade, the lower what comes
 * back after the buyer closes. The wavy line between the vertices is the
 * payment, which passes directly from the buyer to the seller in the one
 * closing.
 *
 * Every number is the SDK's arithmetic (`calculateBonds`,
 * `calculateResolution`, `sdk/src/bonds.ts`), never this file's: the buyer
 * locks twice the payment and each seller twice the running total
 * (`_pullExact`, `src/core/kernel/FigaroCore.sol:200-201`); at the closing
 * the seller receives its bond and the payment, and the buyer its bond less
 * the payment (`FigaroCore.sol:277-281`). One order is drawn, so its running
 * total is its payment.
 *
 * In the `open` state no lower branch is drawn and no payment passes: no
 * clock and no other party can release a bond, so both stay locked until the
 * buyer closes.
 */
export function BuyerSellerExchangeFigure({
    state,
    payment = 100n,
    idPrefix = `buyer-seller-exchange-${state}`,
    className,
    svgProps,
}: BuyerSellerExchangeFigureProps) {
    const { buyerBond, sellerBond } = calculateBonds(payment, payment);
    const { buyerPayout, sellerPayout, netTransfer } = calculateResolution(payment, sellerBond, buyerBond);
    const closed = state === "closed";

    const arrowId = `${idPrefix}-arrow`;
    const payArrowId = `${idPrefix}-pay-arrow`;

    // Geometry, on the figures' 400-unit width.
    const xBuyer = 72;
    const xSeller = 328;
    const vBuyer = 150;
    const vSeller = 250;
    const vy = 120;
    const yTop = 62;
    const yBottom = 178;

    const midUp = (x: number) => (x + (x < 200 ? vBuyer : vSeller)) / 2;
    const midY = (yTop + vy) / 2;

    const wave = paymentWavePath(vBuyer, vSeller, vy);

    const title = closed
        ? "Everyone delivers: the buyer pays the seller directly"
        : "Someone stalls: every bond stays locked";
    const desc = closed
        ? `A buyer on the left and a seller on the right, each drawn as two branches that meet at a point. Before the trade the buyer locks ${buyerBond}, twice the payment, and the seller locks ${sellerBond}, twice the running total. A wavy line between the two points is the payment of ${netTransfer}, from the buyer to the seller, directly, in one transaction. After the buyer closes, the buyer gets ${buyerPayout} back, its bond less the payment, and the seller gets ${sellerPayout} back, its bond plus the payment.`
        : `A buyer on the left and a seller on the right. Before the trade the buyer locks ${buyerBond}, twice the payment, and the seller locks ${sellerBond}, twice the running total. The payment has not passed: a faint dashed line between them reads not paid yet. The buyer's ${buyerBond} and the seller's ${sellerBond} stay locked until the buyer closes.`;

    return (
        <FigureFrame
            idPrefix={idPrefix}
            className={className}
            svgProps={svgProps}
            viewBox="0 0 400 222"
            title={title}
            desc={desc}
        >
            <defs>
                <ArrowMarker id={arrowId} />
                <marker id={payArrowId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                    <path d="M0,0 L10,5 L0,10 z" className="fill-ink-heading" />
                </marker>
            </defs>

            {/* ── The parties, and what each locks before the trade ───── */}
            <text x={xBuyer} y="16" fontSize="13" fontWeight="600" textAnchor="middle" className="fill-ink-primary">Buyer</text>
            <text x={xSeller} y="16" fontSize="13" fontWeight="600" textAnchor="middle" className="fill-ink-primary">Seller</text>

            <text x={xBuyer} y="36" fontSize="12" fontWeight="600" textAnchor="middle" className="fill-ink-primary">locks {buyerBond.toString()}</text>
            <text x={xBuyer} y="50" fontSize="10" textAnchor="middle" className="fill-ink-muted">2 × the payment</text>
            <text x={xSeller} y="36" fontSize="12" fontWeight="600" textAnchor="middle" className="fill-ink-primary">locks {sellerBond.toString()}</text>
            <text x={xSeller} y="50" fontSize="10" textAnchor="middle" className="fill-ink-muted">2 × the running total</text>

            <text x="200" y="66" fontSize="10" textAnchor="middle" className="fill-ink-muted">Before the trade</text>

            {/* Upper branches, each with its arrowhead midway */}
            {[xBuyer, xSeller].map((x) => {
                const v = x < 200 ? vBuyer : vSeller;
                return (
                    <g key={x}>
                        <line x1={x} y1={yTop} x2={midUp(x)} y2={midY} strokeWidth="1.5" className="stroke-ink-muted" markerEnd={`url(#${arrowId})`} />
                        <line x1={midUp(x)} y1={midY} x2={v} y2={vy} strokeWidth="1.5" className="stroke-ink-muted" />
                    </g>
                );
            })}

            {closed ? (
                <>
                    {/* ── The payment ────────────────────────────────── */}
                    <path d={wave} fill="none" strokeWidth="2.5" className="stroke-ink-heading" markerEnd={`url(#${payArrowId})`} />
                    <text x="200" y="102" fontSize="16" fontWeight="600" textAnchor="middle" className="fill-ink-heading">pays {netTransfer.toString()}</text>
                    <text x="200" y="142" fontSize="10" textAnchor="middle" className="fill-ink-muted">directly, in one transaction</text>

                    {/* ── What comes back after the buyer closes ─────── */}
                    <line x1={vBuyer} y1={vy} x2={xBuyer} y2={yBottom} strokeWidth="1.5" className="stroke-ink-muted" markerEnd={`url(#${arrowId})`} />
                    <line x1={vSeller} y1={vy} x2={xSeller} y2={yBottom} strokeWidth="1.5" className="stroke-ink-muted" markerEnd={`url(#${arrowId})`} />
                    <text x="200" y="180" fontSize="10" textAnchor="middle" className="fill-ink-muted">After the buyer closes</text>

                    <text x={xBuyer} y="198" fontSize="12" fontWeight="600" textAnchor="middle" className="fill-ink-primary">gets {buyerPayout.toString()} back</text>
                    <text x={xBuyer} y="212" fontSize="10" textAnchor="middle" className="fill-ink-muted">its bond, less the payment</text>
                    <text x={xSeller} y="198" fontSize="12" fontWeight="600" textAnchor="middle" className="fill-ink-primary">gets {sellerPayout.toString()} back</text>
                    <text x={xSeller} y="212" fontSize="10" textAnchor="middle" className="fill-ink-muted">its bond, plus the payment</text>
                </>
            ) : (
                <>
                    {/* ── No payment has passed ──────────────────────── */}
                    <line x1={vBuyer + 6} y1={vy} x2={vSeller - 6} y2={vy} strokeWidth="1.5" strokeDasharray="4 4" className="stroke-ink-faint" />
                    <text x="200" y="106" fontSize="11" textAnchor="middle" className="fill-ink-muted">not paid yet</text>
                    <text x="200" y="142" fontSize="10" textAnchor="middle" className="fill-ink-muted">until the buyer closes</text>

                    <text x={xBuyer} y="160" fontSize="12" fontWeight="600" textAnchor="middle" className="fill-ink-primary">{buyerBond.toString()} stays locked</text>
                    <text x={xSeller} y="160" fontSize="12" fontWeight="600" textAnchor="middle" className="fill-ink-primary">{sellerBond.toString()} stays locked</text>
                </>
            )}

            <circle cx={vBuyer} cy={vy} r="4" className="fill-ink-primary" />
            <circle cx={vSeller} cy={vy} r="4" className="fill-ink-primary" />
        </FigureFrame>
    );
}
