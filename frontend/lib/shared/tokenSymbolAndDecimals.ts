/**
 * tokenSymbolAndDecimals — the one read of an ERC-20 token's `symbol()` and
 * `decimals()` outside a React hook, for a reader that names a token by what
 * its own contract answers.
 *
 * It throws when either call fails: each caller says what a token that does
 * not answer means on its own surface, and nothing stands in for the answer.
 */
import type { Address, PublicClient } from "viem";
import { ERC20_ABI } from "@figaro-protocol/sdk";

/** What a token's contract answered to `symbol()` and `decimals()`. */
export interface TokenSymbolAndDecimals {
    symbol: string;
    decimals: number;
}

/** Read `symbol()` and `decimals()` of `token`; throws when either fails. */
export async function readTokenSymbolAndDecimals(
    client: Pick<PublicClient, "readContract">,
    token: Address,
): Promise<TokenSymbolAndDecimals> {
    const [symbol, decimals] = await Promise.all([
        client.readContract({ address: token, abi: ERC20_ABI, functionName: "symbol" }),
        client.readContract({ address: token, abi: ERC20_ABI, functionName: "decimals" }),
    ]);
    return { symbol: String(symbol), decimals: Number(decimals) };
}
