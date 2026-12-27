"use client";

import { useCallback, useEffect, useState } from "react";
import type { Abi } from "viem";
import { useReadContract, useWriteContract, useWaitForTransactionReceipt, usePublicClient } from "wagmi";
import { ERC20_ABI } from "@/lib/core/contracts";
import { simulateWrite, type ContractCall } from "@/lib/shared/contractWrite";
import { activeChain } from "@/lib/shared/chains";

/** The ERC-20 `approve(spender, amount)` request, apart from who sends it. */
function approveRequest(token: `0x${string}`, spender: `0x${string}`, amount: bigint) {
    return { address: token, abi: ERC20_ABI as Abi, functionName: "approve", args: [spender, amount] };
}

/** The one ERC-20 `approve(spender, amount)` call from `owner`: what an
 *  approval simulates and sends, and what its gas cost is read for. */
export function erc20ApproveCall(token: `0x${string}`, spender: `0x${string}`, amount: bigint, owner: `0x${string}`): ContractCall {
    return { ...approveRequest(token, spender, amount), account: owner };
}

/** `spender` is the contract that will pull the tokens. Undefined while the
 *  caller does not know it yet (an order whose path is still being read):
 *  nothing is read, an approval is always needed, and `approve` sends nothing. */
function useTokenApproval({ tokenAddress, owner, spender }: { tokenAddress?: `0x${string}` | undefined; owner?: `0x${string}` | undefined; spender: `0x${string}` | undefined }) {
    const { data: allowance, isFetched: allowanceKnown, isRefetching: isAllowanceRefetching, refetch: refetchAllowance } = useReadContract({
        address: tokenAddress,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [owner as `0x${string}`, spender as `0x${string}`],
        query: { enabled: !!owner && !!tokenAddress && !!spender },
    });

    const { writeContract: writeApprove, data: approveHash, isPending: isApprovePending, isError: isApproveWriteError } = useWriteContract();
    const client = usePublicClient();
    // An approve whose simulation reverts is never sent: the party pays no gas
    // for a transaction that cannot grant the allowance, and the failure is the
    // approval's error like a refused send.
    const [isSimulateError, setSimulateError] = useState(false);

    const { data: approveReceipt, isLoading: isApproveConfirming, isSuccess: isApproveReceiptRead, isError: isApproveReceiptError } = useWaitForTransactionReceipt({ hash: approveHash });
    // A mined approve that REVERTED still resolves the receipt query (wagmi
    // reports the query's success with `status: "reverted"`), and it granted
    // no allowance — so only a receipt whose status is "success" is the
    // approval's success, and a reverted one is its error.
    const isApproveReverted = isApproveReceiptRead && approveReceipt?.status === "reverted";
    const isApproveSuccess = isApproveReceiptRead && approveReceipt?.status === "success";
    // wagmi's `writeContract` never throws: a wallet rejection (or any send
    // failure) arrives later as the mutation's error state, and a receipt that
    // cannot be read arrives as the receipt query's. Any of these, or a
    // reverted receipt, ends the approval.
    const isApproveError = isSimulateError || isApproveWriteError || isApproveReceiptError || isApproveReverted;

    // Re-read the allowance once an approve tx has been confirmed so
    // `needsApproval` reflects the updated on-chain state immediately.
    useEffect(() => {
        if (isApproveSuccess) {
            refetchAllowance();
        }
    }, [isApproveSuccess, refetchAllowance]);

    // `needsApproval` answers "must an approve precede the act?" — and while
    // the allowance is still UNKNOWN the safe answer is yes (an approve is
    // idempotent; acting without one reverts). Surfaces that only DISPLAY an
    // authorize step must gate on `allowanceKnown` too, or the button flashes
    // for every wallet whose allowance turns out sufficient.
    const needsApproval = useCallback((amount?: bigint) => {
        if (!allowance) return true;
        if (!amount) return false;
        try {
            return (allowance as bigint) < amount;
        } catch (e) {
            return true;
        }
    }, [allowance]);

    // The one approve call: what `approve` simulates and sends, and what a
    // gas cost is read for before it is sent (`GasCostLine`). Null while the
    // token, the spender or the owner is unknown.
    const approveCall = useCallback((amount: bigint): ContractCall | null => (
        tokenAddress && spender && owner ? erc20ApproveCall(tokenAddress, spender, amount, owner) : null
    ), [tokenAddress, spender, owner]);

    // Simulate, then send: the one write sequence every other write follows
    // (`simulateWriteVerify`), naming the page's chain (`chainId`), so the
    // write refuses a mismatch in the page, before the wallet prompt; the
    // receipt is verified by the query above.
    const approve = useCallback(async (amount: bigint) => {
        if (!tokenAddress || !spender) return;
        setSimulateError(false);
        const call = approveCall(amount);
        if (!client || !call) {
            setSimulateError(true);
            return;
        }
        try {
            await simulateWrite(client, call);
        } catch {
            setSimulateError(true);
            return;
        }
        return writeApprove({ ...approveRequest(tokenAddress, spender, amount), chainId: activeChain.id });
    }, [tokenAddress, spender, writeApprove, client, approveCall]);

    return {
        allowance,
        /** True once the allowance read has completed (a value, or a confirmed
         *  zero) — the display gate for any authorize affordance. */
        allowanceKnown,
        /** True while a known allowance is being read again — after an
         *  approval's receipt, the value in hand is the one from before it. */
        isAllowanceRefetching,
        needsApproval,
        approve,
        /** The approve call for `amount`, as `approve` sends it; null while
         *  the token, the spender or the owner is unknown. */
        approveCall,
        isApprovePending,
        isApproveConfirming,
        isApproveSuccess,
        /** True once the latest approval ended without granting the allowance
         *  — the wallet refused it, the send failed, its receipt could not be
         *  read, or it was mined and reverted. */
        isApproveError,
        refetchAllowance,
    } as const;
}

export default useTokenApproval;
