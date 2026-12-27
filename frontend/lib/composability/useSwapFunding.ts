"use client";

/**
 * useSwapFunding — a party's swap-funded bond leg, the wiring both funding
 * surfaces share: the buyer at checkout (candidates = the seller's accepted
 * tokens) and the seller at /sign (candidates = its own accepted tokens).
 *
 * It holds the funding-token choice, the candidate set (the party's
 * `acceptedTokens` minus the process denomination, empty while the swap
 * composition — the coordinator, and the Permit2 and venue read from it — is
 * being read, where it is unconfigured or did not answer, or where no party
 * is known), the Permit2 authorization of the chosen token for exactly the
 * swap's signed maximum input (the cap, in the funding token's units, never
 * the bond, which is in the process's token), and where that authorization
 * stands against a cap (`authorizationFor`). The
 * panel (`SwapFundingPanel`) renders it; the witness-signed leg itself is
 * built at sign / accept (`lib/checkout/orderCommitmentFlow`).
 */
import { useMemo, useState } from "react";
import useTokenApproval from "@/lib/core/useTokenApproval";
import { hexEqual } from "@/lib/shared/evm";
import { presentValue } from "@/lib/shared/networkRead";
import { extractErrorMessage } from "@/lib/shared/errors";
import { useSwapComposition } from "@/lib/composability/useSwapComposition";
import type { AcceptedTokenMetadata } from "@figaro-protocol/sdk";

/**
 * Where a chosen funding token stands with Permit2 — derived once, read by the
 * panel and by the action beside it (place order, counter-sign):
 *
 *   none        no funding token is chosen
 *   reading     the allowance has not been read yet, or is being read again
 *               (after an approval's receipt the value in hand is stale)
 *   needed      the allowance is known and short of the cap
 *   authorizing the approval is pending or confirming
 *   ready       the allowance is known and covers the cap
 *
 * A commit with a funding leg pulls the token through Permit2, so anything but
 * `none` or `ready` would broadcast a commit that reverts.
 */
export type FundingAuthorization = "none" | "reading" | "needed" | "authorizing" | "ready";

export function fundingAuthorization({
    fundingToken,
    allowanceKnown,
    needsApproval,
    isAuthorizing,
}: {
    fundingToken: `0x${string}` | null;
    /** The allowance in hand is current: read, and not being read again. */
    allowanceKnown: boolean;
    /** The allowance last read is short of the cap. */
    needsApproval: boolean;
    /** The approval transaction is pending or confirming. */
    isAuthorizing: boolean;
}): FundingAuthorization {
    if (!fundingToken) return "none";
    if (isAuthorizing) return "authorizing";
    if (!allowanceKnown) return "reading";
    return needsApproval ? "needed" : "ready";
}

/** Whether the action beside the panel must wait: a chosen funding token that
 *  is not yet authorized. */
export function fundingBlocksTheAct(authorization: FundingAuthorization): boolean {
    return authorization !== "none" && authorization !== "ready";
}

export function useSwapFunding({
    party,
    token,
    acceptedTokens,
}: {
    /** The wallet funding its bond; undefined while unknown (no candidates). */
    party: `0x${string}` | undefined;
    /** The process denomination the swap must yield. */
    token: `0x${string}` | undefined;
    /** The accepted tokens the candidates are drawn from. */
    acceptedTokens: readonly AcceptedTokenMetadata[] | undefined;
}) {
    // Read from the coordinator: while in flight or failed, no swap is offered.
    const contractsRead = useSwapComposition();
    const contracts = presentValue(contractsRead);
    const configured = !!contracts;
    const candidates = useMemo(
        () => (configured && token && party
            ? (acceptedTokens ?? []).filter((t) => !hexEqual(t.address, token))
            : []),
        [configured, token, party, acceptedTokens],
    );
    const [fundingToken, setFundingToken] = useState<`0x${string}` | null>(null);
    // Why the last authorization was not sent: what its `before` threw.
    const [refusal, setRefusal] = useState<string | null>(null);
    const permit2 = useTokenApproval({
        tokenAddress: fundingToken ?? undefined,
        owner: party,
        spender: contracts?.permit2,
    });
    /** Where the chosen token stands with Permit2 against `cap` (the swap's
     *  maximum input, in the funding token's units); a cap not yet known is
     *  never covered. */
    const authorizationFor = (cap: bigint | null): FundingAuthorization => fundingAuthorization({
        fundingToken,
        // Until the cap is known there is nothing to cover it against, so the
        // authorization reads as still being read, never as ready.
        allowanceKnown: cap !== null && permit2.allowanceKnown && !permit2.isAllowanceRefetching,
        needsApproval: cap !== null && permit2.needsApproval(cap),
        isAuthorizing: permit2.isApprovePending || permit2.isApproveConfirming,
    });
    return {
        /** The swap composition's addresses, or null while they are read,
         *  or where none is configured or the coordinator did not answer. */
        contracts,
        /** The same, as the read: pending, absent, failed or present. */
        contractsRead,
        candidates,
        fundingToken,
        setFundingToken: (chosen: `0x${string}` | null) => { setRefusal(null); setFundingToken(chosen); },
        authorizationFor,
        /** The allowance the party gave Permit2 on the chosen token, in that token's units. */
        allowance: permit2.allowance as bigint | undefined,
        /** Send the chosen token's Permit2 approval for exactly `cap`, the
         *  signed maximum input of this swap; nothing for a cap not yet known.
         *  `before` runs first: where it throws, nothing is sent and
         *  `authorizeRefusal` holds its words. */
        authorize: async (cap: bigint | null, before?: () => Promise<void>) => {
            if (!cap) return;
            setRefusal(null);
            try {
                await before?.();
            } catch (cause) {
                setRefusal(extractErrorMessage(cause, "The funding token was not authorized."));
                return;
            }
            await permit2.approve(cap);
        },
        /** The Permit2 approval `authorize` sends for `cap`, whose gas cost
         *  the panel shows before the act; null for a cap not yet known. */
        authorizeCall: (cap: bigint | null) => (cap ? permit2.approveCall(cap) : null),
        /** The approval was refused by the wallet or reverted, or not sent
         *  (`authorizeRefusal`). */
        authorizeFailed: permit2.isApproveError || refusal !== null,
        authorizeRefusal: refusal,
    };
}
