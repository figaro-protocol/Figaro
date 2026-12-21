"use client";

/**
 * useSwapAndCommitActions — broadcast a fully-signed commitment through the
 * WitnessSwapAndCommitCoordinator when either party carries a swap-funded
 * bond leg (the buyer's rides the payload; the seller's is built at accept).
 * Same shape as `useFigaroActions.commit` (sent with the order fee through
 * Multicall3, `sendWithOrderFee`), but the committing call
 * targets the coordinator: it pulls each funded party's input token via their
 * witness-signed Permit2 permit, swaps it at the immutable venue, forwards
 * the proceeds to that party, then calls FigaroCore's `commit`. Composition
 * layer — the coordinator is a contract the frontend composes with, never
 * core (`lib/core` carries only the five core ABIs).
 */
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import type { Abi } from "viem";
import {
    DISABLED_SWAP_FUNDING_LEG,
    WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI,
    type Agreement,
    type Commitment,
    type Hex,
    type SwapFundingLeg,
} from "@figaro-protocol/sdk";
import type { ContractCall } from "@/lib/shared/contractWrite";
import { sendWithOrderFee, type OrderFeeSendClient } from "@/lib/fee/orderFee";
import { namedSwapCoordinator } from "@/lib/composability/swapCoordinatorSetting";

/** The coordinator's `swapAndCommit` of one fully signed commitment with
 *  either party's funding leg (an absent leg is passed disabled): the call
 *  `swapAndCommit` below sends, and the call whose gas cost a page reads
 *  before the send. It goes to the coordinator this browser names, else the
 *  deployment record's (`namedSwapCoordinator`). Null where neither names
 *  one. */
export function swapAndCommitCall(
    commitment: Commitment,
    buyerSig: Hex,
    sellerSig: Hex,
    buyerFunding?: SwapFundingLeg,
    sellerFunding?: SwapFundingLeg,
): Omit<ContractCall, "account"> | null {
    const coordinator = namedSwapCoordinator();
    if (!coordinator) return null;
    return {
        address: coordinator,
        abi: WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI as Abi,
        functionName: "swapAndCommit",
        args: [
            commitment, buyerSig, sellerSig,
            buyerFunding ?? DISABLED_SWAP_FUNDING_LEG,
            sellerFunding ?? DISABLED_SWAP_FUNDING_LEG,
        ],
    };
}

export function useSwapAndCommitActions() {
    const { writeContractAsync } = useWriteContract();
    const { address: account } = useAccount();
    const chainId = useChainId();
    const publicClient = usePublicClient();

    /** Broadcast `swapAndCommit` with either party's funding leg (an absent
     *  leg is passed disabled — that party bonds from its own balance, as in
     *  the plain flow), and the order fee; `agreement` names the process
     *  design whose designer takes its share. */
    const swapAndCommit = async (
        commitment: Commitment,
        buyerSig: Hex,
        sellerSig: Hex,
        agreement: Agreement | null,
        buyerFunding?: SwapFundingLeg,
        sellerFunding?: SwapFundingLeg,
    ): Promise<Hex> => {
        const call = swapAndCommitCall(commitment, buyerSig, sellerSig, buyerFunding, sellerFunding);
        if (!call) {
            throw new Error(
                "Swap-and-commit coordinator address is unconfigured — cannot broadcast a swap-funded order.",
            );
        }
        if (!publicClient) throw new Error("No public client available to send the swap-funded order.");
        if (!account) throw new Error("Wallet not connected.");
        // Sent with the order fee, as FigaroCore's commit is
        // (`sendWithOrderFee`): any coordinator or FigaroCore revert (witness
        // mismatch, output below bond, allowance gap) surfaces by its error
        // name BEFORE the wallet prompt opens.
        const { hash } = await sendWithOrderFee({
            client: publicClient as unknown as OrderFeeSendClient,
            writeContractAsync,
            chainId,
            account,
            commitment,
            agreement,
            committing: call,
            failureMessage: "The swap-funded order was not committed.",
        });
        return hash;
    };

    return { swapAndCommit };
}
