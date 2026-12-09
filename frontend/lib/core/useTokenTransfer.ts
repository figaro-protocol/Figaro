"use client";

import { useCallback, useState } from "react";
import { erc20Abi, type Abi } from "viem";
import { usePublicClient, useWriteContract } from "wagmi";
import { requirePresent, simulateWriteVerify } from "@/lib/shared/contractWrite";

/**
 * useTokenTransfer — the ONE ERC-20 `transfer(to, amount)` write: a wallet
 * sending its own balance of a token to another address. No contract of
 * Figaro's is called and none sees it; the token's own `Transfer` event is
 * its public trace.
 *
 * The write follows the one sequence every write here follows
 * (`simulateWriteVerify`, as `useTokenApproval` does): simulated first, so a
 * transfer the token refuses (a short balance, a blocked address) is never
 * sent and costs no gas; sent on the page's chain; resolved only once its
 * receipt reads `success`. `transfer` returns the confirmed transaction hash
 * and throws the token's refusal otherwise.
 *
 * The ABI is viem's standard ERC-20 (`erc20Abi`): the SDK's `ERC20_ABI`
 * carries no `transfer`, since nothing of the protocol calls it.
 */
export default function useTokenTransfer({ tokenAddress, owner }: {
    tokenAddress: `0x${string}` | undefined;
    owner: `0x${string}` | undefined;
}) {
    const client = usePublicClient();
    const { writeContractAsync } = useWriteContract();
    const [isSending, setSending] = useState(false);

    const transfer = useCallback(async (to: `0x${string}`, amount: bigint): Promise<`0x${string}`> => {
        const token = requirePresent(tokenAddress, "The token of this process is not known.");
        const account = requirePresent(owner, "Connect a wallet to send a transfer.");
        const publicClient = requirePresent(client, "The page has no connection to the chain.");
        setSending(true);
        try {
            return await simulateWriteVerify({
                client: publicClient,
                writeContractAsync,
                address: token,
                abi: erc20Abi as Abi,
                functionName: "transfer",
                args: [to, amount],
                account,
                failureMessage: "The transfer was mined and reverted: no tokens moved.",
            });
        } finally {
            setSending(false);
        }
    }, [tokenAddress, owner, client, writeContractAsync]);

    return { transfer, isSending } as const;
}
