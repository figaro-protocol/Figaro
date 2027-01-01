import type { BaseFigureProps } from "@/components/figures/BaseFigureProps";
import { AbsentStep } from "@/components/figures/AbsentStep";
import { ArrowMarker } from "@/components/figures/ArrowMarker";
import { FigureFrame } from "@/components/figures/FigureFrame";

export type LockedFundsStateFigureProps = BaseFigureProps;

/** One state: its numbered circle, its name and the line under it. */
function State({ cx, cy, r, number, circle, strokeWidth, digit, name, note }: {
    cx: number; cy: number; r: number; number: number; circle: string; strokeWidth: string; digit: string; name: string; note: string;
}) {
    return (
        <>
            <circle cx={cx} cy={cy} r={r} className={circle} strokeWidth={strokeWidth} />
            <text x={cx} y={cy + 9} fontSize="26" fontWeight="700" textAnchor="middle" className={digit}>{number}</text>
            <text x={cx} y={cy + r + 22} fontSize="12" fontWeight="600" textAnchor="middle" className="fill-ink-heading">{name}</text>
            <text x={cx} y={cy + r + 37} fontSize="9" textAnchor="middle" className="fill-ink-muted">{note}</text>
        </>
    );
}

/** Where one party's tokens sit in a state: its name, the bar and what the bar holds. */
function PartyTokens({ cx, y, party, bar, outline = false, width = 88, note }: {
    cx: number; y: number; party: string; bar: string; outline?: boolean; width?: number; note: string;
}) {
    return (
        <>
            <text x={cx} y={y} fontSize="9" fontWeight="600" textAnchor="middle" className="fill-ink-body">{party}</text>
            <rect x={cx - 44} y={y + 6} width={width} height="8" rx="2" className={bar} strokeWidth={outline ? "0.75" : undefined} />
            <text x={cx} y={y + 26} fontSize="8" textAnchor="middle" className="fill-ink-muted">{note}</text>
        </>
    );
}

/**
 * The bond state machine, derived read-only from FigaroCore
 * (`src/core/kernel/FigaroCore.sol`):
 *
 *   Unknown (orderStatus 0) --commit()--> Committed/Active (orderStatus 1)
 *     --resolveProcess()--> Resolved (orderStatus 2)
 *
 * `commit()` requires both signatures and pulls both bonds in the same
 * call (`_pullExact` `FigaroCore.sol:154`, again at `FigaroCore.sol:155`).
 * `resolveProcess()` is buyer-only (`msg.sender != ps.rootBuyer` reverts
 * `NotProcessBuyer` `FigaroCore.sol:189`) and atomic across every active
 * order in the process (`IncompleteOrderList` `FigaroCore.sol:192` requires
 * the full set; payouts happen in one loop, `FigaroCore.sol:198-220`).
 *
 * The two absent transitions are load-bearing, not missing features —
 * `docs/DESIGN_DECISIONS.md` §3 ("No admin, no escape hatch —
 * by design") and §5 ("Buyer key loss permanently locks bonds — by
 * design"): "There is no timeout, no recovery path, no admin override."
 * If the buyer never calls resolveProcess, Committed simply persists —
 * this figure draws that as a stable state, never as a bond "trapped" or
 * "held hostage" (the failure-story doctrine: the buyer's own signature
 * is the only door, by design, not a bug to be excused).
 */
export function LockedFundsStateFigure({
    idPrefix = "locked-funds-state",
    className,
    svgProps,
}: LockedFundsStateFigureProps) {
    const arrowId = `${idPrefix}-arrow`;

    const cy = 90;
    const r = 32;
    const cx1 = 66;
    const cx2 = 200;
    const cx3 = 334;

    return (
        <FigureFrame
            idPrefix={idPrefix}
            className={className}
            svgProps={svgProps}
            viewBox="0 0 400 384"
            title="The three states of one order"
            desc={
                <>
                    Three states of one order and two steps between them.
                    An order not yet committed becomes committed when both
                    parties have signed and the smart contract locks both
                    bonds: the buyer&apos;s, twice the payment, and the
                    seller&apos;s, twice the value through its order. A
                    committed order becomes resolved only when the buyer
                    resolves, for every order in the process at once: the
                    seller is paid and its bond refunded, and the
                    buyer&apos;s bond is refunded less the payment. Two
                    exits from a committed order do not exist: no timeout
                    and no override from outside the parties.
                </>
            }
            caption={
                <>
                    No timeout and no override from outside the parties are not gaps — they are the
                    mechanism. Removing either would give one party an escape
                    hatch the other can be forced through.
                </>
            }
        >
                <defs>
                    <ArrowMarker id={arrowId} />
                </defs>

                {/* ── State spine ─────────────────────────────────────── */}
                <text x="200" y="16" fontSize="10" textAnchor="middle" className="fill-ink-muted font-mono">
                    the state of one order
                </text>

                {/* The commit and resolve arrows, each label under its arrow's middle. A
                    label under an arrow takes two lines: on one it is wider than the
                    gap between the circles, which are drawn over it. */}
                {[
                    { act: "commit", from: cx1, to: cx2, lines: ["both sign;", "both bonds locked"] },
                    { act: "resolve", from: cx2, to: cx3, lines: ["buyer only,", "all at once"] },
                ].map(({ act, from, to, lines }) => {
                    const middle = (from + to) / 2;
                    return (
                        <g key={act}>
                            <line
                                x1={from + r} y1={cy} x2={to - r} y2={cy}
                                className="stroke-ink-muted" strokeWidth="1.5"
                                markerEnd={`url(#${arrowId})`}
                            />
                            <text x={middle} y={cy - 20} fontSize="11" fontWeight="600" textAnchor="middle" className="fill-ink-heading font-mono">
                                {act}
                            </text>
                            <text y={cy + 16} fontSize="8.5" textAnchor="middle" className="fill-ink-muted">
                                <tspan x={middle}>{lines[0]}</tspan>{" "}
                                <tspan x={middle} dy="11">{lines[1]}</tspan>
                            </text>
                        </g>
                    );
                })}

                {/* Unknown */}
                <State cx={cx1} cy={cy} r={r} number={1} circle="fill-paper stroke-default" strokeWidth="1.5" digit="fill-ink-faint" name="Not committed" note="no bond locked yet" />

                {/* Committed / Active */}
                <State cx={cx2} cy={cy} r={r} number={2} circle="fill-subtle stroke-default-strong" strokeWidth="2.5" digit="fill-ink-heading" name="Committed" note="bonds locked" />

                {/* Resolved */}
                <State cx={cx3} cy={cy} r={r} number={3} circle="fill-subtle-hover stroke-default" strokeWidth="1.5" digit="fill-ink-faint" name="Resolved" note="paid and refunded" />

                {/* ── Two non-transitions off Committed ──────────────── */}
                {[
                    { x: 140, absent: "no timeout exists", note: "bonds do not expire" },
                    { x: 260, absent: "nobody can reach in", note: "no address can force it" },
                ].map(({ x, absent, note }) => (
                    <g key={x}>
                        <line x1={cx2} y1="170" x2={x} y2="222" strokeDasharray="4 3" className="stroke-ink-faint" strokeWidth="1.25" />
                        <AbsentStep x={x} y={228} r={9} reach={6.5} />
                        <text x={x} y="252" fontSize="9.5" fontWeight="600" textAnchor="middle" className="fill-ink-body">{absent}</text>
                        <text x={x} y="264" fontSize="8" textAnchor="middle" className="fill-ink-muted">{note}</text>
                    </g>
                ))}

                {/* ── Where each party's stake sits, per state ───────── */}
                <g>
                    <PartyTokens cx={cx1} y={296} party="buyer" bar="fill-none stroke-default" outline note="tokens in wallet" />
                    <PartyTokens cx={cx1} y={342} party="seller" bar="fill-none stroke-default" outline note="tokens in wallet" />
                </g>

                <g>
                    <PartyTokens cx={cx2} y={296} party="buyer" bar="fill-default-strong" note="2× payment, locked" />
                    <PartyTokens cx={cx2} y={342} party="seller" bar="fill-ink-heading" note="2× running total, locked" />
                </g>

                <g>
                    <PartyTokens cx={cx3} y={296} party="buyer" bar="fill-subtle-hover stroke-default" outline width={44} note="bond refunded, less payment" />
                    <PartyTokens cx={cx3} y={342} party="seller" bar="fill-ink-heading" note="bond refunded, and paid" />
                </g>
        </FigureFrame>
    );
}
