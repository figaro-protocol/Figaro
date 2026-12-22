/**
 * A test's own call to `FigaroCore.commit`, with no order fee.
 *
 * The SDK sends every commit with the order fee (`commitWithOrderFee`), which
 * needs Multicall3, a DAO treasury and a founder's address on the chain. The
 * chain tests that use this deploy the Core alone on a bare Anvil and test
 * what is read back from it, so they call the Core as any account may: the
 * Core takes no ETH and never reads its sender.
 */
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import { CORE_ABI } from "../src/abis.js";
import type { Commitment } from "../src/types.js";

export async function commitDirect(
    walletClient: WalletClient,
    _publicClient: PublicClient,
    coreAddress: Address,
    commitment: Commitment,
    buyerSig: Hex,
    sellerSig: Hex,
): Promise<{ hash: Hex }> {
    const hash = await walletClient.writeContract({
        chain: walletClient.chain ?? null,
        account: walletClient.account!,
        address: coreAddress,
        abi: CORE_ABI,
        functionName: "commit",
        args: [commitment, buyerSig, sellerSig],
    });
    return { hash };
}
