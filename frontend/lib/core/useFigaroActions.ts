// Core hook for Figaro protocol actions (unified commit, Commitment[] resolution)

import { useWriteContract, useWaitForTransactionReceipt, useAccount, useChainId, usePublicClient } from "wagmi";
import type { Abi } from "viem";
import { CORE_ABI, CONTRACTS } from "@/lib/core/contracts";
import { simulateWriteVerify, type ContractCall } from "@/lib/shared/contractWrite";
import { sendWithOrderFee, type OrderFeeSendClient } from "@/lib/fee/orderFee";
import type { Agreement, Commitment } from "@figaro-protocol/sdk";

// Re-export for existing consumers
export type { Commitment };

/** FigaroCore's `commit` of one fully signed commitment: the call `commit`
 *  below sends with the order fee, and the call whose gas cost a page reads
 *  before the send. */
export function coreCommitCall(
    commitment: Commitment,
    buyerSig: `0x${string}`,
    sellerSig: `0x${string}`,
): Omit<ContractCall, "account"> {
    return {
        address: CONTRACTS.core as `0x${string}`,
        abi: CORE_ABI as Abi,
        functionName: "commit",
        args: [commitment, buyerSig, sellerSig],
    };
}

/** FigaroCore's `resolveProcess` over every open order's signed commitment:
 *  the call `resolveProcess` below sends, and the call whose gas cost a page
 *  reads before the send. */
export function coreResolveCall(processId: string, commitments: Commitment[]): Omit<ContractCall, "account"> {
    return {
        address: CONTRACTS.core as `0x${string}`,
        abi: CORE_ABI as Abi,
        functionName: "resolveProcess",
        args: [processId as `0x${string}`, commitments],
    };
}

export const useFigaroActions = () => {

    // Call wagmi/react hooks unconditionally to satisfy Rules of Hooks
    const { writeContractAsync, data: hash, isPending } = useWriteContract();
    const { isLoading: isConfirming, isSuccess: isConfirmed } = useWaitForTransactionReceipt({ hash });
    const { address: account } = useAccount();
    const chainId = useChainId();
    const publicClient = usePublicClient();

    /** What a write is sent with, or the refusal where either is missing. */
    const requireSender = () => {
        if (!publicClient) throw new Error("No public client available to send the transaction.");
        if (!account) throw new Error("Wallet not connected.");
        return { client: publicClient, account };
    };

    /** One write through the shared simulate → send → verify: the dry-run
     *  catches a wrong contract address, a short ERC-20 allowance, an invalid
     *  signature or any FigaroCore revert BEFORE the wallet prompt opens, and
     *  the revert is reported by FigaroCore's error name. */
    const send = async (
        call: { address: `0x${string}`; abi: Abi; functionName: string; args: readonly unknown[] },
        failureMessage: string,
    ): Promise<`0x${string}`> => {
        const sender = requireSender();
        return simulateWriteVerify({ ...call, ...sender, writeContractAsync, failureMessage });
    };

    // Unified commit: root and sub-orders use the same function.
    // Root orders: processId = 0x00...00, runningTotal = payment
    // Sub-orders: processId = existing process, runningTotal = prev + payment
    // Sent with the order fee in one Multicall3 transaction
    // (`sendWithOrderFee`); `agreement` names the process design whose
    // designer takes its share.
    const commit = async (
        commitment: Commitment,
        buyerSig: `0x${string}`,
        sellerSig: `0x${string}`,
        agreement: Agreement | null,
    ): Promise<`0x${string}`> => {
        const { client, account } = requireSender();
        const { hash } = await sendWithOrderFee({
            client: client as unknown as OrderFeeSendClient,
            writeContractAsync,
            chainId,
            account,
            commitment,
            agreement,
            committing: coreCommitCall(commitment, buyerSig, sellerSig),
            failureMessage: "The order was not committed.",
        });
        return hash;
    };

    // Resolve process: takes full Commitment[] (FigaroCore re-derives orderHash from each).
    const resolveProcess = async (
        processId: string,
        commitments: Commitment[]
    ): Promise<`0x${string}`> => send(coreResolveCall(processId, commitments), "The process was not resolved.");

    return {
        // Core actions: unified commit, Commitment[] resolution.
        commit,
        resolveProcess,

        // Transaction state
        hash,
        isPending,
        isConfirming,
        isConfirmed,
    };
};
