"use client";

/**
 * ReclaimStakeRow — one registration of the address a list shows, with its
 * stake-reclaim affordance (the two steps of `ReclaimStake`).
 *
 * The one row shape for every staked-intent family a designer of record lists
 * by wallet: the registered clauses (`RegisteredClausesReclaim`) and the
 * designer landing's registered agreements (`RegisteredAgreementsReclaim`). The reclaim
 * itself, with its gate, its caveat and its failure line, is `ReclaimStake`,
 * which the process design's view uses too. The caller supplies the family's
 * withdraw hook's `withdraw`, so each registry's own revert copy surfaces.
 *
 * A list may show another address's registrations (`?wallet=0x…`): the row
 * then reads the same, and offers no reclaim and no caveat about one, since
 * only the registrant signs either step (`signerIsRegistrant`).
 *
 * Test ids are `${family}-reclaim-row-${key}`, `${family}-reclaim-state-${key}`,
 * `${family}-withdraw-button`, `${family}-withdraw-gate-disagreement`,
 * `${family}-withdraw-caveat`, `${family}-withdraw-error`.
 */

import type { ReactNode } from "react";
import type { WithdrawClauseOrProcessDesign } from "@/lib/registries/withdrawGate";
import { truncateHex } from "@/lib/shared/formatHex";
import { ReclaimStakeButton, ReclaimStakeNotices, useReclaimStake } from "@/components/registries/ReclaimStake";

export function ReclaimStakeRow({
    family,
    registrationKey,
    target,
    title,
    meta,
    stakeWithdrawn,
    withdraw,
    onReclaimed,
    signerIsRegistrant,
}: {
    /** The registry family's noun, in the test ids and the copy. */
    family: "clause" | "agreement";
    registrationKey: `0x${string}`;
    /** The gate's target — the same registration, by its family's key. */
    target: WithdrawClauseOrProcessDesign;
    title: ReactNode;
    /** The row's descriptive line, before its stake state. */
    meta: ReactNode;
    stakeWithdrawn: boolean;
    withdraw: (key: `0x${string}`) => Promise<unknown>;
    onReclaimed: () => void;
    /** Whether the connected wallet registered this row: the one that may reclaim. */
    signerIsRegistrant: boolean;
}) {
    const reclaim = useReclaimStake({ target, noun: family, withdraw, signerIsRegistrant, stakeWithdrawn, onReclaimed });
    const { withdrawn, stakeHeld } = reclaim;

    return (
        <li
            className="rounded-lg border border-default bg-paper px-5 py-3 flex flex-col gap-2"
            data-testid={`${family}-reclaim-row-${registrationKey}`}
        >
            <div className="flex items-start gap-4">
                <div className="flex-1 min-w-0">
                    <p className="text-base font-semibold text-ink-heading truncate">{title}</p>
                    <p className="text-[11px] text-ink-muted mt-1">
                        {meta}
                        {" · "}
                        <span
                            className={withdrawn ? "text-ink-muted" : "text-success-fg"}
                            data-testid={`${family}-reclaim-state-${registrationKey}`}
                        >
                            {!withdrawn ? "live" : stakeHeld ? "withdrawn, stake held" : "stake reclaimed"}
                        </span>
                    </p>
                </div>
                <ReclaimStakeButton
                    reclaim={reclaim}
                    testId={`${family}-withdraw-button`}
                    className="py-1.5 rounded border-default text-ink-heading font-semibold disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                />
            </div>
            <ReclaimStakeNotices reclaim={reclaim} testIdPrefix={`${family}-withdraw`} />
            <p className="font-mono text-[10px] text-ink-muted" title={registrationKey}>
                {truncateHex(registrationKey, { head: 10, tail: 6 })}
            </p>
        </li>
    );
}
