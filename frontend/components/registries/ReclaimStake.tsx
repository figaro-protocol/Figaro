"use client";

/**
 * ReclaimStake — the reclaim of one registration's stake in the list of keys,
 * for every staked-intent family: a clause, an agreement or a process design.
 * It is two steps. The request (`requestWithdrawal`) withdraws the entry at
 * once and starts the wait; the claim (`withdraw`) pays the stake to the
 * connected wallet once the chain says the wait is over, or to another
 * address the registrant enters after its own wallet refused the transfer
 * (`StakeRecipientField`). One state (`useReclaimStake`), one button
 * (`ReclaimStakeButton`) and one set of notices (`ReclaimStakeNotices`); a
 * surface places the button and the notices where its layout has room for
 * them (`ReclaimStakeRow` inside its row, the design view in its toolbar and
 * its page strips).
 *
 * Only the registrant is offered the reclaim (`signerIsRegistrant`): no one
 * else can sign either step. The request is closed while the advisory
 * withdraw gate (`useWithdrawGate`) is being read and while a VERIFIED
 * in-flight trade composes the registration. The claim is closed until the
 * wait is over, and nothing stands once the stake is paid. A gate
 * that could not be read offers no reclaim at all and says why. In-flight
 * trades the wallet cannot verify never close it: they are the caveat.
 *
 * The caller supplies its family's `withdraw` (`useWithdrawStake`), which
 * sends the request, so each family's own revert text reaches the failure
 * line. The claim is `useStakeClaim`.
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
import { useStakeClaim } from "@/lib/registries/useWithdrawStake";
import { StakeRecipientField, useStakeRecipient } from "@/components/registries/StakeRecipientField";
import { formatBlockTimestamp } from "@/lib/shared/formatTimestamp";
import { HistoryDisagreementNotice } from "@/components/runtime/HistoryDisagreementNotice";
import { getBatchVerifiers } from "@/lib/core/batchVerifiers";
import { CONTRACTS } from "@/lib/core/contracts";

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
    const recipient = useStakeRecipient(error);
    const key = target ? registrationKeyOf(target) : null;
    // A reclaim this surface sent reads as done until the chain's own answer
    // catches up. Held by key, so another registration never inherits it.
    const [reclaimedKey, setReclaimedKey] = useState<`0x${string}` | null>(null);
    const withdrawn = stakeWithdrawn || (key !== null && reclaimedKey === key);
    const gateFailed = gate.status === "absent" || gate.status === "failed";
    // The second step: the requested stake the list still holds, read only
    // once the entry is withdrawn.
    const { release, claim, refetch: refetchRelease } = useStakeClaim(target, withdrawn);
    const held = release.status === "present" && release.value.releaseAt !== 0n ? release.value : null;
    const paid = withdrawn && release.status === "present" && release.value.releaseAt === 0n;

    const reclaim = () => {
        if (!key) return;
        void run(RECLAIM_FAILED, async () => {
            if (withdrawn) {
                await claim(recipient.to ?? undefined);
            } else {
                await withdraw(key);
                setReclaimedKey(key);
            }
            refetchRelease();
            onReclaimed?.();
        });
    };

    const label = !withdrawn
        ? (busy ? "Withdrawing…" : "Reclaim stake")
        : paid
            ? "Stake reclaimed"
            : busy
                ? "Reclaiming…"
                : held?.due
                    ? "Claim stake"
                    : "Stake locked";
    const title = !withdrawn
        ? (withdrawBlockedReason(gate)
            ?? `Withdraw this ${noun} and ask for your registration stake back. The binding stays anchored and the ${noun} de-surfaces for new compositions at once; the stake is paid to you in a second step, after the withdrawal cooldown.`)
        : paid
            ? `This ${noun}'s registration stake has already been reclaimed.`
            : held?.due
                ? `The withdrawal cooldown has passed. Claim this ${noun}'s registration stake to your wallet.`
                : held
                    ? `This ${noun} is withdrawn. Its stake is released ${formatBlockTimestamp(held.releaseAt)}.`
                    : `This ${noun} is withdrawn. Whether its stake is still held could not be read.`;

    return {
        withdrawn,
        /** Withdrawn, with its stake still held by the list of keys for the wait. */
        stakeHeld: held !== null,
        /** Whether the button stands: for the registrant, and never beside a gate that could not be read. */
        offered: signerIsRegistrant && key !== null && (withdrawn || !gateFailed),
        disabled: busy || (withdrawn ? !held?.due || recipient.blocksClaim : !withdrawGateOpen(gate)),
        label,
        title,
        reclaim,
        /** The gate's read failed: the surface says that no reclaim is offered. */
        undecided: signerIsRegistrant && !withdrawn && gate.status === "failed",
        /** In-flight trades the wallet cannot verify: said beside an open reclaim, never closing it. */
        caveat: signerIsRegistrant && !withdrawn ? withdrawUnverifiedCaveat(gate) : null,
        error,
        /** The field for another recipient, offered once the wallet refused its own stake. */
        recipient,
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
 * the caveat about trades the wallet cannot verify, the failure line, and the
 * field for another recipient once the wallet refused its own stake. Test
 * ids are `${testIdPrefix}-gate-disagreement`, `-caveat`, `-error` and `-recipient`. With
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
                    contracts={[CONTRACTS.core, ...getBatchVerifiers()]}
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
            {reclaim.recipient.offered && placed(
                <StakeRecipientField recipient={reclaim.recipient} testId={`${testIdPrefix}-recipient`} />,
            )}
        </>
    );
}
