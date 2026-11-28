"use client";

/**
 * useUsageRecorder — the usage-recording write to `UsageCounter`, a contract
 * of the designer rewards (`lib/rewards/`), never of the Core.
 *
 * `recordUse` is PERMISSIONLESS by design: UsageCounter re-verifies every
 * fact from state the chain already holds (order RESOLVED; for a process's
 * first order, the provenance leaf's merkle proof against the signed
 * checkoutHash), so nothing about the caller is trusted. The resolve
 * capability plans these before the buyer resolves (`planUsageRecords`, from
 * the counter's own fact read by `fetchClaimContext`) and sends them right
 * after — count usage when it happens.
 *
 * A write can meet the counter's reverts — `AlreadyCounted` (the seller was
 * counted for this process already), `SellerNotStaked`, `SellerNotSeasoned`
 * and `ProcessDesignNotSeasoned` (the stake and seasoning gates) among them.
 * The plan repeats no seller; each planned write is then SIMULATED here first
 * and sent only if the simulation passes, so no revert is ever sent — the
 * wallet signs only writes the counter accepts. The first order's write
 * passes even when a seasoning gate refuses its count: the counter keeps its
 * attribution and does not revert. Anyone can send a missed one later.
 */

import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import type { Abi, PublicClient } from "viem";
import { USAGE_COUNTER_ABI, fetchUsageClaimContext, type Commitment, type UsageClaimContext } from "@figaro-protocol/sdk";
import { getUsageCounter } from "@/lib/rewards/contracts";
import { simulateWrite, simulateWriteVerify, type ContractCall } from "@/lib/shared/contractWrite";

type Hex = `0x${string}`;

/** One usage write: `UsageCounter.recordUse`'s arguments. On a process's
 *  first order, the agreement and process design its provenance leaf names
 *  and the leaf's sorted-pair proof under the order's checkoutHash; on any
 *  other order, zero, zero and no proof. */
export interface UsageWrite {
    order: Commitment;
    agreementHash: Hex;
    processDesignHash: Hex;
    proof: readonly Hex[];
}

export function useUsageRecorder() {
    const { writeContractAsync } = useWriteContract();
    const publicClient = usePublicClient();
    const { address: account } = useAccount();

    // Fail loudly here — never let a malformed NEXT_PUBLIC_USAGE_COUNTER
    // reach a read or a write with a garbage address.
    const requireCounter = () => {
        const usageCounter = getUsageCounter();
        if (!usageCounter) throw new Error("UsageCounter address not configured (NEXT_PUBLIC_USAGE_COUNTER).");
        return usageCounter;
    };
    const requireClient = () => {
        if (!publicClient) throw new Error("No public client available to read the UsageCounter.");
        return publicClient;
    };

    /** The counter's fact — its provenance leaf key — read once from the
     *  deployment being called; it serves every order of the process. */
    const fetchClaimContext = (): Promise<UsageClaimContext> =>
        fetchUsageClaimContext(requireClient() as unknown as PublicClient, requireCounter());

    const usageCall = (write: UsageWrite): ContractCall => {
        if (!account) throw new Error("Wallet not connected.");
        return {
            address: requireCounter(),
            abi: USAGE_COUNTER_ABI as Abi,
            account,
            functionName: "recordUse",
            args: [write.order, write.agreementHash, write.processDesignHash, [...write.proof]],
        };
    };

    /** Throws the counter's revert, by its error name, when the write would
     *  not land — the planner's check before it asks the wallet. */
    const simulateUsage = (write: UsageWrite): Promise<void> =>
        simulateWrite(requireClient(), usageCall(write));

    /** Send one usage write through the shared simulate → send → verify. */
    const recordUsage = async (write: UsageWrite): Promise<Hex> =>
        simulateWriteVerify({
            ...usageCall(write),
            client: requireClient(),
            writeContractAsync,
            failureMessage: "The usage was not recorded.",
        });

    return { fetchClaimContext, simulateUsage, recordUsage };
}
