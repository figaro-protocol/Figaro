"use client";

/**
 * usePayoutRoutingActions — broadcast a resolved wallet's payout split
 * through the payout-routing contract the seller named in this browser
 * (`payoutRoutingSetting.ts` keeps it, one per chain; `payoutRouting.ts` owns
 * the open set of split interfaces and the leg vocabulary).
 *
 * No contract is supplied by the app or the deployment record: with none
 * named, nothing routes. Once one is named, its code is read and the first
 * registered reader that answers it is the interface the split uses
 * (`splitInterface`): `reading` while the read is in flight, `none` when the
 * address holds no code or no reader answers, else the reader's role.
 * Before any approval the code is read again and a reader must answer, so an
 * address that holds no code, or code no reader answers, is never approved.
 * The split's own dry run comes after the approval, since the contract takes
 * the tokens through it: the split pulls the legs' total via transferFrom, so
 * an allowance below the total is topped up first (approve → receipt →
 * split). Each step waits its receipt and checks status — a mined-but-reverted
 * approve must surface, not flow on.
 */
import { useEffect, useState } from "react";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import type { Hex } from "viem";
import { simulateWriteVerify, type ContractCall } from "@/lib/shared/contractWrite";
import { ERC20_ABI } from "@/lib/core/contracts";
import { erc20ApproveCall } from "@/lib/core/useTokenApproval";
import { readPayoutRoutingContract, writePayoutRoutingContract } from "@/lib/composability/payoutRoutingSetting";
import {
    findPayoutSplitReader, payoutTotal, validatePayoutLegs,
    type PayoutLeg, type PayoutSplitContext, type PayoutSplitReader,
} from "@/lib/composability/payoutRouting";
import { isEmptyHex } from "@/lib/shared/evm";

/** Which split interface the named contract answers. */
export type PayoutSplitInterface =
    | { status: "reading" }
    | { status: "none" }
    | { status: "answered"; role: string };

type FoundReader = { role: string; reader: PayoutSplitReader };

export function usePayoutRoutingActions() {
    const { writeContractAsync } = useWriteContract();
    const { address: account } = useAccount();
    const publicClient = usePublicClient();
    const [isRouting, setIsRouting] = useState(false);
    // Read from this browser when the state is created; the panel renders
    // only once mounted, so the server render never shows it.
    const [contract, setContractState] = useState<`0x${string}` | null>(() => readPayoutRoutingContract());
    // The reader that answered for one contract. A result for another
    // contract than the one named counts as a read in flight.
    const [answered, setAnswered] = useState<{ contract: `0x${string}`; found: FoundReader | null } | null>(null);

    useEffect(() => {
        if (!contract || !publicClient) return;
        let canceled = false;
        void findPayoutSplitReader(splitClient(publicClient), contract)
            .catch(() => null)
            .then((found) => { if (!canceled) setAnswered({ contract, found }); });
        return () => { canceled = true; };
    }, [contract, publicClient]);

    const found = contract && answered?.contract === contract ? answered.found : undefined;
    const splitInterface: PayoutSplitInterface =
        found === undefined ? { status: "reading" } : found === null ? { status: "none" } : { status: "answered", role: found.role };

    /** Name (or, with null, clear) the payout-routing contract for the page's
     *  chain. Returns false when the value is not an address. */
    const setContract = (address: string | null): boolean => {
        if (!writePayoutRoutingContract(address)) return false;
        setContractState(readPayoutRoutingContract());
        return true;
    };

    /** Route `legs` of `token` through the named contract in one atomic batch.
     *  Returns the split's transaction hash. */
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
            if (isEmptyHex(code)) {
                throw new Error(`No contract is deployed at ${router} on this chain. Nothing was approved.`);
            }
            const reader = (await findPayoutSplitReader(splitClient(publicClient), router))?.reader;
            if (!reader) {
                throw new Error(`The contract at ${router} answers no split interface this page knows. Nothing was approved.`);
            }
            const allowance = await publicClient.readContract({
                address: token,
                abi: ERC20_ABI,
                functionName: "allowance",
                args: [account, router],
            }) as bigint;
            const calls = payoutRoutingCalls(reader, router, token, legs, account);
            if (allowance < total) {
                await simulateWriteVerify({
                    client: publicClient,
                    writeContractAsync,
                    ...calls.approve,
                    failureMessage: "Token approval reverted on-chain.",
                });
            }

            // Dry run of the split, after the approval it draws on: an
            // over-balance batch or a reverting leg surfaces before the
            // wallet prompt for the split opens.
            return await simulateWriteVerify({
                client: publicClient,
                writeContractAsync,
                ...calls.split,
                failureMessage: "Payout routing reverted on-chain.",
            });
        } finally {
            setIsRouting(false);
        }
    };

    /** The two calls `routeTokenPayout` would send for `legs` through the
     *  named contract, or null with none named, no wallet, or no reader that
     *  answers the contract. */
    const payoutCalls = (token: `0x${string}`, legs: readonly PayoutLeg[]): PayoutRoutingCalls | null =>
        contract && account && found ? payoutRoutingCalls(found.reader, contract, token, legs, account) : null;

    return { contract, account, setContract, splitInterface, routeTokenPayout, payoutCalls, isRouting, isAvailable: !!account };
}

/** The two transactions a split may send: the approval of the total to the
 *  routing contract, sent only when the allowance falls short of it, then the
 *  split itself, as the answering reader builds it. */
interface PayoutRoutingCalls {
    approve: ContractCall;
    split: ContractCall;
}

function payoutRoutingCalls(
    reader: PayoutSplitReader, router: `0x${string}`, token: `0x${string}`, legs: readonly PayoutLeg[], account: `0x${string}`,
): PayoutRoutingCalls {
    const { abi, functionName, args } = reader.splitCall(token, legs);
    return {
        approve: erc20ApproveCall(token, router, payoutTotal(legs), account),
        split: { address: router, abi, functionName, args, account },
    };
}

/** The page's client as a reader asks the chain: the code and the views. */
function splitClient(client: NonNullable<ReturnType<typeof usePublicClient>>) {
    return {
        getCode: (args: { address: `0x${string}` }) => client.getCode(args),
        readContract: ((args) => client.readContract(args as Parameters<typeof client.readContract>[0])) as PayoutSplitContext["readContract"],
    };
}
