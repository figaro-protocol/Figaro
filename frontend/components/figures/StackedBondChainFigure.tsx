import type { ReactNode } from "react";
import type { BaseFigureProps } from "@/components/figures/BaseFigureProps";
import { FigureFrame } from "@/components/figures/FigureFrame";

export interface StackedBondChainLeg {
    name: string;
    role: string;
    payment: number;
}

export interface StackedBondChainFigureProps extends BaseFigureProps {
    /** The chain, in COMMIT ORDER (load-bearing, not editorial: each seller
     *  bonds twice the accumulator AT ITS OWN COMMIT, so reordering changes
     *  every bond and every payout). The caller supplies the legs it narrates;
     *  the figure carries none of its own. */
    legs: readonly StackedBondChainLeg[];
    /** Accessible title of the chain the caller passes. */
    figureTitle: string;
    /** Accessible long description of the chain the caller passes. */
    figureDesc: string;
    /** The figcaption. */
    caption: ReactNode;
}

// FigaroCore bond/payout math (src/core/kernel/FigaroCore.sol, `commit` and
// `resolveProcess`): root sellerBond = 2×payment (== 2×runningTotal,
// since a root order's runningTotal must equal its payment);
// sub-order sellerBond = 2×runningTotal; buyerBond = 2×payment on every
// order; resolution sellerPayout = 2×runningTotal + payment, buyerPayout
// = payment.
function buildNodes(legs: readonly StackedBondChainLeg[]) {
    let cumulative = 0;
    return legs.map((leg) => {
        const priorCumulative = cumulative;
        cumulative += leg.payment;
        const sellerBond = 2 * cumulative;
        const buyerBond = 2 * leg.payment;
        const sellerPayout = 2 * cumulative + leg.payment;
        const buyerPayout = leg.payment;
        return { ...leg, priorCumulative, cumulative, sellerBond, buyerBond, sellerPayout, buyerPayout };
    });
}

const fmt = (n: number) => n.toFixed(2);

const BAR_X = 24;
const BAR_W = 280;
const BLOCK_H = 164;
const BASE_Y0 = 50;

export function StackedBondChainFigure({
    idPrefix = "stacked-bond-chain",
    className,
    svgProps,
    legs,
    figureTitle,
    figureDesc,
    caption,
}: StackedBondChainFigureProps) {
    // A chain of no orders is no process: every mark of this figure is one
    // order's or a total over the orders, so there is nothing to draw, and a
    // frame alone would name and caption a chain it does not show.
    if (legs.length === 0) return null;

    const nodes = buildNodes(legs);
    const totalPayment = nodes[nodes.length - 1].cumulative;
    const maxBond = nodes[nodes.length - 1].sellerBond; // == 2 × totalPayment
    const pxPerUnit = BAR_W / maxBond;

    const viewHeight = BASE_Y0 + nodes.length * BLOCK_H + 56;

    return (
        <FigureFrame
            idPrefix={idPrefix}
            className={className}
            svgProps={svgProps}
            viewBox={`0 0 400 ${viewHeight}`}
            title={figureTitle}
            desc={figureDesc}
            caption={caption}
        >
                {/* Legend */}
                <rect x="24" y="18" width="14" height="10" rx="2" className="fill-subtle-hover stroke-default" strokeWidth="0.5" />
                <text x="42" y="27" fontSize="9" className="fill-ink-muted">value accumulated (upstream orders)</text>
                <rect x="24" y="34" width="14" height="10" rx="2" className="fill-ink-heading" />
                <text x="42" y="43" fontSize="9" className="fill-ink-muted">this order&apos;s own payment</text>

                {nodes.map((node, i) => {
                    const baseY = BASE_Y0 + 20 + i * BLOCK_H;
                    const priorW = node.priorCumulative * pxPerUnit;
                    const ownW = node.payment * pxPerUnit;
                    const bondW = node.sellerBond * pxPerUnit;

                    return (
                        <g key={node.name}>
                            <text x="24" y={baseY} fontSize="13" fontWeight="600" className="fill-ink-heading">
                                {i + 1} · {node.name} — {node.role}
                            </text>
                            <text x="24" y={baseY + 18} fontSize="11" className="fill-ink-body">
                                payment in: {fmt(node.payment)}
                            </text>

                            <text x="24" y={baseY + 38} fontSize="10" className="fill-ink-body">
                                cumulative value → {fmt(node.cumulative)}
                            </text>
                            <rect x={BAR_X} y={baseY + 44} width={BAR_W} height="10" rx="2" className="fill-none stroke-default" strokeWidth="0.75" />
                            {priorW > 0 && (
                                <rect x={BAR_X} y={baseY + 44} width={priorW} height="10" rx="2" className="fill-subtle-hover" />
                            )}
                            <rect x={BAR_X + priorW} y={baseY + 44} width={ownW} height="10" className="fill-ink-heading" />

                            <text x="24" y={baseY + 70} fontSize="10" className="fill-ink-body">
                                seller bond = 2 × cumulative → {fmt(node.sellerBond)}
                            </text>
                            <rect x={BAR_X} y={baseY + 76} width={BAR_W} height="10" rx="2" className="fill-none stroke-default" strokeWidth="0.75" />
                            <rect x={BAR_X} y={baseY + 76} width={bondW} height="10" className="fill-default-strong" />

                            <text x="24" y={baseY + 100} fontSize="10" className="fill-ink-muted">
                                buyer bond = 2 × payment → {fmt(node.buyerBond)}
                            </text>
                            <text x="24" y={baseY + 116} fontSize="10" className="fill-ink-body">
                                resolves → seller {fmt(node.sellerPayout)} · buyer {fmt(node.buyerPayout)}
                            </text>
                        </g>
                    );
                })}

                <text x="200" y={viewHeight - 24} fontSize="11" textAnchor="middle" className="fill-ink-body">
                    Resolution is atomic — {nodes.length === 2 ? "both orders resolve together, or neither does" : `all ${nodes.length} orders resolve together, or none do`}.
                </text>
                <text x="200" y={viewHeight - 10} fontSize="8.5" textAnchor="middle" className="fill-ink-muted">
                    Total payment {fmt(totalPayment)} · buyer bonds 2× each payment as that order commits ({fmt(2 * totalPayment)} in all)
                </text>
        </FigureFrame>
    );
}
