"use client";

/**
 * ReclaimStake — the reclaim of one registration's stake in the list of keys
 * (`withdrawDeposit`), for every staked-intent family: a clause, an agreement
 * or a process design. One state (`useReclaimStake`), one button
 * (`ReclaimStakeButton`) and one set of notices (`ReclaimStakeNotices`); a
 * surface places the button and the notices where its layout has room for
 * them (`ReclaimStakeRow` inside its row, the design view in its toolbar and
 * its page strips).
 *
 * Only the registrant is offered the reclaim (`signerIsRegistrant`): no one
 * else can sign `withdrawDeposit`. The reclaim is closed while the advisory
 * withdraw gate (`useWithdrawGate`) is being read, while a VERIFIED in-flight
 * trade composes the registration, and once the stake is reclaimed. A gate
 * that could not be read offers no reclaim at all and says why. In-flight
 * trades the wallet cannot verify never close it: they are the caveat.
 *
 * The caller supplies its family's `withdraw` (`useWithdrawStake`), so each
 * family's own revert text reaches the failure line.
 */

import { useState, type ReactNode } from "react";
import { useBusyAction } from "@/lib/shared/useBusyAction";
import { Button } from "@/components/ui/Button";
import {
    WITHDRAW_GATE_EVENTS,
    WITHDRAW_GATE_UNDECIDED,
    useWithdrawGate,
    withdrawGateOpen,
    withdrawBlockedReason,
    withdrawUnverifiedCaveat,
    type WithdrawClauseOrProcessDesign,
} from "@/lib/registries/withdrawGate";
import { HistoryDisagreementNotice } from "@/components/runtime/HistoryDisagreementNotice";
import { CONTRACTS, getBatchVerifier } from "@/lib/core/contracts";

/** The failure line of a stake claim whose cause carries no message of its own. */
export const RECLAIM_FAILED = "Reclaiming the stake failed.";

/** The key a target is registered under, in its family's kind. */
function registrationKeyOf(target: WithdrawClauseOrProcessDesign): `0x${string}` {
    switch (target.kind) {
        case "clause": return target.clauseKey;
        case "process-design": return target.processDesignHash;
        case "agreement": return target.agreementHash;
    }
}

export function useReclaimStake({
    target,
    noun,
    withdraw,
    signerIsRegistrant,
    stakeWithdrawn,
    onReclaimed,
}: {
    /** The registration, by its family's key; null while a surface has none to show. */
    target: WithdrawClauseOrProcessDesign | null;
    /** The family's noun, in the button's title: "clause", "agreement", "process design". */
    noun: string;
    withdraw: (key: `0x${string}`) => Promise<unknown>;
    /** Whether the connected wallet registered it: the one that may reclaim. */
    signerIsRegistrant: boolean;
    /** What the chain last answered for the stake. */
    stakeWithdrawn: boolean;
    onReclaimed?: () => void;
}) {
    const { gate } = useWithdrawGate(target);
    const { busy, error, run } = useBusyAction();
    const key = target ? registrationKeyOf(target) : null;
    // A reclaim this surface sent reads as done until the chain's own answer
    // catches up. Held by key, so another registration never inherits it.
    const [reclaimedKey, setReclaimedKey] = useState<`0x${string}` | null>(null);
    const withdrawn = stakeWithdrawn || (key !== null && reclaimedKey === key);
    const gateFailed = gate.status === "absent" || gate.status === "failed";

    const reclaim = () => {
        if (!key) return;
        void run(RECLAIM_FAILED, async () => {
            await withdraw(key);
            setReclaimedKey(key);
            onReclaimed?.();
        });
    };

    return {
        withdrawn,
        /** Whether the button stands: for the registrant, and never beside a gate that could not be read. */
        offered: signerIsRegistrant && key !== null && (withdrawn || !gateFailed),
        disabled: busy || withdrawn || !withdrawGateOpen(gate),
        label: withdrawn ? "Stake reclaimed" : busy ? "Reclaiming…" : "Reclaim stake",
        title: withdrawn
            ? `This ${noun}'s registration stake has already been reclaimed.`
            : (withdrawBlockedReason(gate)
                ?? `Reclaim your registration stake. The binding stays anchored; the ${noun} de-surfaces for new compositions.`),
        reclaim,
        /** The gate's read failed: the surface says that no reclaim is offered. */
        undecided: signerIsRegistrant && !withdrawn && gate.status === "failed",
        /** In-flight trades the wallet cannot verify: said beside an open reclaim, never closing it. */
        caveat: signerIsRegistrant && !withdrawn ? withdrawUnverifiedCaveat(gate) : null,
        error,
    };
}

export type ReclaimStakeState = ReturnType<typeof useReclaimStake>;

/** The reclaim's button, or nothing where no reclaim is offered. `className` is the surface's own placement. */
export function ReclaimStakeButton({ reclaim, testId, className }: { reclaim: ReclaimStakeState; testId: string; className?: string }) {
    if (!reclaim.offered) return null;
    return (
        <Button
            type="button"
            variant="outline"
            size="compact"
            onClick={reclaim.reclaim}
            disabled={reclaim.disabled}
            className={className}
            data-testid={testId}
            title={reclaim.title}
        >
            {reclaim.label}
        </Button>
    );
}

/**
 * What the reclaim says beside its button: that the gate could not be decided,
 * the caveat about trades the wallet cannot verify, and the failure line. Test
 * ids are `${testIdPrefix}-gate-disagreement`, `-caveat` and `-error`. With
 * `stripClassName` each stands in a page strip of that class.
 */
export function ReclaimStakeNotices({ reclaim, testIdPrefix, stripClassName }: { reclaim: ReclaimStakeState; testIdPrefix: string; stripClassName?: string }) {
    const placed = (notice: ReactNode) => (stripClassName ? <div className={stripClassName}>{notice}</div> : notice);
    return (
        <>
            {reclaim.undecided && placed(
                <HistoryDisagreementNotice
                    lead={WITHDRAW_GATE_UNDECIDED}
                    eventNames={WITHDRAW_GATE_EVENTS}
                    contracts={[CONTRACTS.core, getBatchVerifier()]}
                    testId={`${testIdPrefix}-gate-disagreement`}
                />,
            )}
            {reclaim.caveat && placed(
                <p className="text-xs text-ink-muted" role="status" data-testid={`${testIdPrefix}-caveat`}>
                    {reclaim.caveat}
                </p>,
            )}
            {reclaim.error && placed(
                <p className={`${stripClassName ? "text-sm" : "text-xs"} text-error-fg`} role="alert" data-testid={`${testIdPrefix}-error`}>
                    Reclaim failed: {reclaim.error}
                </p>,
            )}
        </>
    );
}
