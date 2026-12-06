"use client";

/**
 * usePayoutRoutingActions — broadcast a resolved wallet's payout split
 * through the payout-routing contract the seller named in this browser
 * (`payoutRoutingSetting.ts` keeps it, one per chain; `payoutRouting.ts` owns
 * the one interface the app speaks, Disperse's, and the leg vocabulary).
 *
 * No contract is supplied by the app or the deployment record: with none
 * named, nothing routes. Before any approval the named address must hold
 * code, so a mistyped address that holds none is never approved. The split's
 * own dry run comes after the approval, since the contract takes the tokens
 * through it: `disperseToken` pulls the batch total via transferFrom, so an
 * allowance below the total is topped up first (approve → receipt →
 * disperse). Each step waits its receipt and checks status — a
 * mined-but-reverted approve must surface, not flow on.
 */
import { useState } from "react";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import type { Abi, Hex } from "viem";
import { simulateWriteVerify } from "@/lib/shared/contractWrite";
import { ERC20_ABI } from "@/lib/core/contracts";
import { readPayoutRoutingContract, writePayoutRoutingContract } from "@/lib/composability/payoutRoutingSetting";
import { DISPERSE_ABI, payoutTotal, validatePayoutLegs, type PayoutLeg } from "@/lib/composability/payoutRouting";

export function usePayoutRoutingActions() {
    const { writeContractAsync } = useWriteContract();
    const { address: account } = useAccount();
    const publicClient = usePublicClient();
    const [isRouting, setIsRouting] = useState(false);
    // Read from this browser when the state is created; the panel renders
    // only once mounted, so the server render never shows it.
    const [contract, setContractState] = useState<`0x${string}` | null>(() => readPayoutRoutingContract());

    /** Name (or, with null, clear) the payout-routing contract for the page's
     *  chain. Returns false when the value is not an address. */
    const setContract = (address: string | null): boolean => {
        if (!writePayoutRoutingContract(address)) return false;
        setContractState(readPayoutRoutingContract());
        return true;
    };

    /** Route `legs` of `token` through the named contract in one atomic batch.
     *  Returns the disperse transaction hash. */
    const routeTokenPayout = async (token: `0x${string}`, legs: readonly PayoutLeg[]): Promise<Hex> => {
        // The address the panel shows is the one approved: the hook's state.
        const router = contract;
        if (!router) throw new Error("No payout-routing contract is named in this browser.");
        const problem = validatePayoutLegs(legs);
        if (problem) throw new Error(problem);
        if (!publicClient || !account) throw new Error("Wallet not connected.");

        const total = payoutTotal(legs);
        setIsRouting(true);
        try {
            const code = await publicClient.getCode({ address: router });
            if (!code || code === "0x") {
                throw new Error(`No contract is deployed at ${router} on this chain. Nothing was approved.`);
            }
            const allowance = await publicClient.readContract({
                address: token,
                abi: ERC20_ABI,
                functionName: "allowance",
                args: [account, router],
            }) as bigint;
            if (allowance < total) {
                await simulateWriteVerify({
                    client: publicClient,
                    writeContractAsync,
                    address: token,
                    abi: ERC20_ABI as Abi,
                    functionName: "approve",
                    args: [router, total],
                    account,
                    failureMessage: "Token approval reverted on-chain.",
                });
            }

            // Dry run of the split, after the approval it draws on: an
            // over-balance batch or a reverting leg surfaces before the
            // wallet prompt for the split opens.
            return await simulateWriteVerify({
                client: publicClient,
                writeContractAsync,
                address: router,
                abi: DISPERSE_ABI as Abi,
                functionName: "disperseToken",
                args: [token, legs.map((l) => l.recipient), legs.map((l) => l.amount)],
                account,
                failureMessage: "Payout routing reverted on-chain.",
            });
        } finally {
            setIsRouting(false);
        }
    };

    return { contract, setContract, routeTokenPayout, isRouting, isAvailable: !!account };
}
