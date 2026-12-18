"use client";

/**
 * DispatchRacePanel — the race alternative beside the manual counterparty
 * picker at checkout.
 *
 * The same derived absence the picker resolves (an unbound sub-order), filled
 * by racing the market instead: unsigned drafts go to every candidate whose
 * catalog can price the node, each answer says "available at my posted
 * price", and the cheapest valid answer wins at window close. A draft that
 * holds a private clause goes out in its public form, and only the winner
 * receives it whole before it counter-signs. The buyer may close the race early or pick any reply instead —
 * selection authority stays with the buyer (buyer dominance); the mechanism
 * only supplies the default. Presentational: the race state machine lives in
 * `useDispatchRace`, threaded in whole from the checkout surface.
 *
 * Each draft goes sealed to its seller's published key, and a seller that
 * publishes none gets no draft; the panel offers no choice to send one
 * unsealed. Before the wallet is asked to sign reply keys, the panel says how
 * many it asks before the race, how many during it, and whether one more
 * may come at the delivery to an agent winner (`replyKeySignaturesLine`),
 * and keeps saying it while the race runs.
 */

import { useState } from "react";
import { replyKeySignaturesLine, type useDispatchRace } from "@/lib/checkout/dispatchRace";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { tokenFigure } from "@/lib/shared/utils";
import { parseSendableToken, typedAmountRefusal } from "@/lib/shared/typedAmount";
import { truncateHex } from "@/lib/shared/formatHex";
import { namedPathContract } from "@/lib/core/signedCommitment";
import { PresentationCheck } from "@/components/runtime/PresentationCheck";

/** The buyer's checkout-time policy for this run — window, candidate count,
 *  and (on the quotes leg) the ceiling. Never stored anywhere. */
export interface RaceStartPolicy {
    windowMs: number;
    maxCandidates?: number;
    /** Decimal string in display units; present = the RFQ leg (candidates
     *  set the price under this ceiling). */
    ceiling?: string;
}

const FIELD = "rounded px-2 py-1.5 focus-visible:border-transparent";

interface Props {
    race: ReturnType<typeof useDispatchRace>;
    onStart: (policy: RaceStartPolicy) => void;
    tokenSymbol: string;
    decimals: number | undefined;
    /** A checkout attempt is signing or sending: the race's outcome feeds
     *  it, so the reset controls wait until it ends. */
    attemptInFlight?: boolean;
}

// lint-allow-duplicate-symbol: the panel that renders the race state useDispatchRace holds
export function DispatchRacePanel({ race, onStart, tokenSymbol, decimals, attemptInFlight = false }: Props) {
    const { step, error, candidates, repliedCount, result, quoting, confirming } = race;
    const [windowSeconds, setWindowSeconds] = useState("120");
    const [maxCandidates, setMaxCandidates] = useState("");
    const [ceiling, setCeiling] = useState("");

    if (step === "idle") {
        const windowMs = Math.max(1, Number(windowSeconds) || 120) * 1000;
        const k = Number(maxCandidates);
        const policy: Omit<RaceStartPolicy, "ceiling"> = {
            windowMs,
            ...(Number.isInteger(k) && k > 0 ? { maxCandidates: k } : {}),
        };
        const ceilingRefused = typedAmountRefusal(ceiling, decimals);
        return (
            <Card className="rounded-lg p-4 space-y-3" data-testid="race-panel">
                <p className="text-xs text-ink-body">
                    Or form the market: every registered member whose catalog can
                    serve this order receives your draft; whoever counter-signs is
                    in, and the cheapest wins unless you pick otherwise.
                </p>
                <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs text-ink-body">
                        Window (seconds)
                        <Input
                            type="number" min="1" value={windowSeconds}
                            onChange={(e) => setWindowSeconds(e.target.value)}
                            className={FIELD} data-testid="race-window-input"
                        />
                    </label>
                    <label className="text-xs text-ink-body">
                        Candidates (blank = all)
                        <Input
                            type="number" min="1" value={maxCandidates}
                            onChange={(e) => setMaxCandidates(e.target.value)}
                            className={FIELD} data-testid="race-k-input"
                        />
                    </label>
                </div>
                <p className="text-xs text-ink-muted" data-testid="race-sealing-line">
                    Each draft goes sealed to the seller&apos;s published sealing key. Unless your
                    profile publishes a sealing key this browser keeps, your wallet signs one reply
                    key per such seller before its draft goes; the race says how many first, and no
                    signature moves any token. A seller that publishes no sealing key gets no
                    draft: it must publish its key first.
                </p>
                <Button type="button" onClick={() => onStart(policy)} className="w-full" data-testid="race-start">
                    Race at posted prices
                </Button>
                <div className="space-y-2 border-t border-default pt-3">
                    <p className="text-xs text-ink-body">
                        Or request quotes: candidates name their own price under your
                        ceiling — for work no posted price fits.
                    </p>
                    <label className="text-xs text-ink-body">
                        Your ceiling ({tokenSymbol})
                        <Input
                            type="text" inputMode="decimal" value={ceiling} placeholder="0.00"
                            onChange={(e) => setCeiling(e.target.value)}
                            className={FIELD} data-testid="quote-ceiling-input"
                        />
                    </label>
                    {ceilingRefused && <p className="text-xs text-error-fg" role="alert" data-testid="quote-ceiling-invalid">{ceilingRefused}</p>}
                    <Button
                        type="button"
                        onClick={() => onStart({ ...policy, ceiling: ceiling.trim() })}
                        disabled={parseSendableToken(ceiling, decimals) === null}
                        className="w-full"
                        data-testid="quote-start"
                    >
                        Request quotes
                    </Button>
                </div>
            </Card>
        );
    }

    if (step === "drafting") {
        return (
            <Card className="rounded-lg p-4" data-testid="race-panel">
                <p className="text-sm text-ink-body">Drafting offers…</p>
            </Card>
        );
    }

    if (step === "signing") {
        return (
            <Card className="rounded-lg p-4" data-testid="race-panel">
                <p className="text-sm text-ink-body" data-testid="race-reply-signatures">{replyKeySignaturesLine(race.replySignatures)}</p>
            </Card>
        );
    }

    if (step === "racing") {
        const signaturesLine = replyKeySignaturesLine(race.replySignatures);
        return (
            <Card className="rounded-lg p-4 space-y-3" data-testid="race-panel">
                {signaturesLine && (
                    <p className="text-xs text-ink-body" data-testid="race-reply-signatures">{signaturesLine}</p>
                )}
                <p className="text-xs font-semibold text-ink-muted">
                    {quoting ? "Requesting quotes from" : "Racing"} {candidates.length} candidate{candidates.length === 1 ? "" : "s"} — {repliedCount} {quoting ? "quoted" : "available"}
                </p>
                <ul className="space-y-2">
                    {candidates.map((c) => (
                        <li
                            key={c.address}
                            className="flex items-center justify-between gap-3 rounded border border-default p-2"
                            data-testid={`race-candidate-${c.address.toLowerCase()}`}
                            data-payment={c.payment.toString()}
                            data-replied={c.replied ? "true" : "false"}
                        >
                            <div className="min-w-0">
                                <p className="text-xs font-mono text-ink-body truncate">{truncateHex(c.address)}</p>
                                <p className="text-xs text-ink-muted truncate">{c.itemName}</p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                {/* On the quotes leg an unreplied row has no price
                                    yet — the payment field still holds the ceiling
                                    the draft went out at, which is not a quote. */}
                                {(!quoting || c.replied) && (
                                    <span className="text-xs font-semibold text-ink-primary">
                                        {tokenFigure(c.payment, decimals)} {tokenSymbol}
                                    </span>
                                )}
                                {c.replied ? (
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="compact"
                                        onClick={() => race.pick(c.address)}
                                        className="rounded border-default px-2 py-1"
                                        data-testid={`race-pick-${c.address.toLowerCase()}`}
                                    >
                                        Choose
                                    </Button>
                                ) : (
                                    <span className="text-xs text-ink-muted">{quoting ? "awaiting quote…" : "waiting…"}</span>
                                )}
                            </div>
                        </li>
                    ))}
                </ul>
                {confirming && (
                    <p className="text-xs text-ink-body" data-testid="race-confirming" data-seller={confirming.toLowerCase()}>
                        {truncateHex(confirming)} answered first. They now receive the order whole, with its
                        private terms, and are asked to counter-sign it. If they do not, the next answer is asked.
                    </p>
                )}
                <Button
                    type="button"
                    onClick={race.selectNow}
                    disabled={repliedCount === 0}
                    className="w-full"
                    data-testid="race-select-now"
                >
                    {quoting ? "Take the best quote now" : "Take the best offer now"}
                </Button>
            </Card>
        );
    }

    if (step === "done" && result) {
        return (
            <Card className="rounded-lg p-4 space-y-2" data-testid="race-panel">
                <p className="text-xs font-semibold text-ink-muted">Race winner</p>
                <p className="text-sm font-mono text-ink-body" data-testid="race-winner" data-seller={result.selection.seller.toLowerCase()}>
                    {truncateHex(result.selection.seller)} — {result.selection.price} {tokenSymbol}
                </p>
                <p className="text-xs text-ink-muted">
                    Their counter-signature rides your order: placing it delivers a
                    commit-ready order to them.
                </p>
                {/* The winner's credential presentations, checked before the
                    buyer places the order. A race draft is signed for the
                    direct path. The outcome gates nothing. */}
                {result.reply && <PresentationCheck payload={result.reply} contract={namedPathContract("direct")} holder="seller" testId="race-presentations" />}
                <Button
                    type="button"
                    variant="link"
                    size="sm"
                    onClick={race.reset}
                    disabled={attemptInFlight}
                    className="px-0 self-start text-xs text-ink-muted hover:text-ink-body underline"
                    data-testid="race-reset"
                >
                    Race again
                </Button>
            </Card>
        );
    }

    return (
        <Card className="rounded-lg p-4 space-y-2" data-testid="race-panel">
            <p className="text-sm text-error-fg" data-testid="race-error">{error ?? "The race failed."}</p>
            <Button
                type="button"
                variant="link"
                size="sm"
                onClick={race.reset}
                disabled={attemptInFlight}
                className="px-0 self-start text-xs text-ink-muted hover:text-ink-body underline"
                data-testid="race-reset"
            >
                Try again
            </Button>
        </Card>
    );
}
