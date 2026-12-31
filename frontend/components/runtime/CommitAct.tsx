"use client";

/**
 * CommitAct — what every act that commits a signed order reads before any
 * wallet prompt, and the one button that opens such an act.
 *
 * The acts: the accept of an order relayed for this wallet's
 * counter-signature and the send of an order relayed back fully signed
 * (`/orders`, `YourTurnCard`), the send of a kept copy signed by both
 * (`/orders`, the signed-by-both row), and the send of a fully signed order
 * read on `/sign`. `FigaroCore.commit` recovers both signatures and asks
 * nothing of the sender; each bond is pulled from its own party.
 *
 * `useCommitActReads` holds the reads; `CommitActButton` and
 * `CommitDeadlineHold` render what they decide. Each surface keeps its own
 * frame, words and test ids.
 */

import { useMemo } from "react";
import { useBlock } from "wagmi";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import type { ResolutionUniverse } from "@figaro-protocol/sdk";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/Button";
import { commitBroadcastCall } from "@/lib/checkout/orderCommitmentFlow";
import { CHAIN_TIME_UNREAD_TEXT, DEADLINE_PASSED_TEXT, deadlinePassed } from "@/lib/checkout/commitDeadline";
import { usePayloadContract, usePayloadPath } from "@/lib/checkout/pathChoice";
import { isRetiredBatchVerifier } from "@/lib/core/batchVerifiers";
import { useCheckedRelay } from "@/lib/registries/useCheckedRelay";
import { namedPathContract } from "@/lib/core/signedCommitment";
import type { KnownRelay } from "@/lib/core/useRelayActions";
import { ownBond } from "@/lib/core/walletProcessQueries";
import useTokenApproval from "@/lib/core/useTokenApproval";
import { useApproveThenAct } from "@/hooks/useApproveThenAct";
import type { ContractCall } from "@/lib/shared/contractWrite";
import { FAILED, PENDING, present, type NetworkRead, presentValue } from "@/lib/shared/networkRead";

/** The time of the chain's latest block, watched; unread while `watch` is false. */
function useChainTime(watch: boolean): NetworkRead<bigint> {
    const latest = useBlock({ watch, query: { enabled: watch } });
    if (!watch) return PENDING;
    return latest.data ? present(latest.data.timestamp) : latest.isError ? FAILED : PENDING;
}

/** What an act that commits a signed order reads before any wallet prompt:
 *
 *  - the path the order was signed for, read from its signature (the bond is
 *    approved to that path's contract, unknown until the read lands). A
 *    payload with no signature names no path; `unsignedIsDirect` reads it as
 *    the direct path, the one a draft is drafted and validated on;
 *  - on the batch path, the relay in use (`useCheckedRelay`);
 *  - the allowance of `bond`, the connected party's own bond, which the act
 *    approves after the flow's confirm and before the broadcast
 *    (`beforeBroadcast`). A wallet that is neither party has no bond and
 *    approves nothing, since the Core pulls none from it;
 *  - the commitment's deadline against the chain's latest block, never the
 *    device clock: the Core refuses a commitment whose deadline is before
 *    the block that carries it, so past it no act is offered, and none is
 *    offered while the chain's time is unread. `watchDeadline: false` reads
 *    no block (a page whose order on screen is not one to send yet). The
 *    flow reads the chain's time again when the party confirms, before
 *    anything is asked of the wallet (`assertDeadlineStands`,
 *    `lib/checkout/commitDeadline.ts`): a deadline that passes with the
 *    agreement preview open stops the act there, in the same words. */
export function useCommitActReads(
    payload: CommitmentPayload | null,
    account: `0x${string}` | undefined,
    { unsignedIsDirect = false, watchDeadline = true }: { unsignedIsDirect?: boolean; watchDeadline?: boolean } = {},
) {
    const commitment = payload?.commitment;
    const pathRead = usePayloadPath(payload);
    const orderPath: ResolutionUniverse | null = payload && unsignedIsDirect && !payload.buyerSig && !payload.sellerSig
        ? "direct"
        : presentValue(pathRead);
    const onBatchPath = orderPath === "batch";
    // The contract the order is signed for: the one its signature verifies
    // under. On the batch path that is the live verifier, or one the
    // deployment replaced for an order of a process that verifier holds; the
    // bond is approved to it and the relay must land there. Unread, or for a
    // payload no party signed yet, the path's own contract.
    const signedFor = presentValue(usePayloadContract(onBatchPath ? payload : null))?.contract ?? null;
    const orderContract = signedFor ?? (orderPath ? namedPathContract(orderPath) : undefined);
    const holder = onBatchPath && signedFor && isRetiredBatchVerifier(signedFor) ? signedFor : null;
    const buyer = commitment?.buyer;
    const seller = commitment?.seller;
    const relayParties = useMemo(() => (buyer && seller ? [buyer, seller] as `0x${string}`[] : []), [buyer, seller]);
    const relays = useCheckedRelay(relayParties, onBatchPath, holder);
    const relay = relays.relay;
    // No act while the path is read, or on the batch path with no relay in use.
    const pathReady = orderPath === "direct" || (onBatchPath && relay !== null);

    // Only a party bonds: the Core pulls 2 × payment from the buyer and
    // 2 × running total from the seller, and nothing from a sender.
    const bond = commitment ? ownBond(account, commitment) : null;
    const { needsApproval, approve, approveCall, isApprovePending, isApproveConfirming, isApproveSuccess, isApproveError } = useTokenApproval({
        tokenAddress: commitment?.token as `0x${string}` | undefined,
        owner: bond === null ? undefined : account,
        spender: orderContract,
    });
    const { ensureApproval } = useApproveThenAct({ needsApproval, approve, isApproveSuccess, isApproveError });
    const isApproving = isApprovePending || isApproveConfirming;
    const approvalOwed = bond !== null && orderPath !== null && needsApproval(bond);
    const beforeBroadcast = (beforeApproval?: () => Promise<void>): Promise<void> => {
        if (bond === null) return Promise.resolve();
        if (!beforeApproval || !needsApproval(bond)) return ensureApproval(bond);
        return beforeApproval().then(() => ensureApproval(bond));
    };

    const chainTime = useChainTime(watchDeadline);
    const expired = !!commitment && chainTime.status === "present" && deadlinePassed(commitment, chainTime.value);
    const offered = chainTime.status === "present" && !expired;

    /** The gas cost's call: the next transaction this wallet sends for the
     *  act, read for the exact call. The bond approval while the allowance
     *  falls short (on either path); else, for the send of a fully signed
     *  direct-path order (`sendsSigned`), the broadcast itself. The batch
     *  path's commit goes to the relay, and an accept's broadcast waits on a
     *  signature not yet made, so neither has a figure before the act. */
    const gasCall = (sendsSigned: boolean): ContractCall | null => {
        if (!payload || !offered || !pathReady) return null;
        if (approvalOwed && bond !== null) return approveCall(bond);
        return sendsSigned && orderPath === "direct" ? commitBroadcastCall(payload, account) : null;
    };

    return {
        pathRead, orderPath, orderContract, onBatchPath, relays, relay, pathReady,
        bond, isApproving, approvalOwed, beforeBroadcast,
        chainTime, expired, offered, gasCall,
    };
}

export type CommitActReads = ReturnType<typeof useCommitActReads>;

/** The button that opens a commit act: rendered only while the act is
 *  offered (the chain's time read, the deadline not passed), held while the
 *  path or the relay is unread, while the bond approval is out, and while
 *  the act runs. It hands the act the bond-approval step the flow runs after
 *  its confirm and before the broadcast, and the relay a batch-path order is
 *  sent to (null on the direct path, or with none checked). */
export function CommitActButton({ reads, onAct, acting, words, testId, size, className }: {
    reads: CommitActReads;
    onAct: (beforeBroadcast: () => Promise<void>, relay: KnownRelay | null) => void;
    acting: boolean;
    words: { act: string; acting: string };
    testId: string;
    size?: ComponentProps<typeof Button>["size"];
    className?: string;
}) {
    if (!reads.offered) return null;
    return (
        <Button
            type="button"
            size={size}
            onClick={() => onAct(reads.beforeBroadcast, reads.relay)}
            disabled={acting || reads.isApproving || !reads.pathReady}
            className={className}
            data-testid={testId}
        >
            {reads.isApproving ? "Approving bond…" : acting ? words.acting : words.act}
        </Button>
    );
}

/** Why no commit act is offered: the deadline has passed by the chain's
 *  time, or the chain's time could not be read. Nothing otherwise. The words
 *  are the ones the flow stops a confirmed act with (`commitDeadline.ts`). */
export function CommitDeadlineHold({ reads, testIdPrefix, className = "" }: { reads: CommitActReads; testIdPrefix: string; className?: string }) {
    if (reads.expired) {
        return (
            <p className={`${className} text-xs text-ink-muted`.trim()} data-testid={`${testIdPrefix}-expired`}>
                {DEADLINE_PASSED_TEXT}
            </p>
        );
    }
    if (reads.chainTime.status === "failed") {
        return (
            <p className={`${className} text-xs text-warning-fg`.trim()} data-testid={`${testIdPrefix}-time-unread`}>
                {CHAIN_TIME_UNREAD_TEXT}
            </p>
        );
    }
    return null;
}

/** The deadline sentence an order's own card is showing (`CommitDeadlineHold`), or null. */
export function deadlineHoldText(reads: Pick<CommitActReads, "expired" | "chainTime">): string | null {
    if (reads.expired) return DEADLINE_PASSED_TEXT;
    return reads.chainTime.status === "failed" ? CHAIN_TIME_UNREAD_TEXT : null;
}

/** The line a section of `/orders` shows for its last failed act. A deadline
 *  sentence belongs to the order's own card, which holds the order for as long
 *  as it is true, so the line is left out while a card of `payloads` says it. */
export function CommitActError({ error, payloads, testId }: { error: string | null; payloads: readonly CommitmentPayload[]; testId: string }) {
    const chainTime = useChainTime(true);
    const onACard = payloads.some(({ commitment }) => error === deadlineHoldText({
        chainTime,
        expired: chainTime.status === "present" && deadlinePassed(commitment, chainTime.value),
    }));
    if (!error || onACard) return null;
    return <p className="text-sm text-error-fg" data-testid={testId}>{error}</p>;
}
