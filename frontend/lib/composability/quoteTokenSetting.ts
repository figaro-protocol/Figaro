/**
 * quoteTokenSetting — the token a party has the checkout quote its payment
 * in, kept in this browser, one address per chain (`contractSetting.ts`).
 *
 * No deployment record names such a token, and the build names none: with
 * no setting the checkout shows no quote. The figure it shows is a quote a
 * swap venue gives at one moment, never the payment's worth: a token is an
 * asset whose worth is read elsewhere, and an amount of a token is never
 * value by itself (`quotePaymentInToken`, `swapFunding.ts`). The party names
 * the token on `/endpoints` (`QuoteTokenSetting`), where the page checks
 * that the address answers `symbol()` and `decimals()` on the chain.
 */
import type { PublicClient } from "viem";
import { checkContractCode, contractSetting, type ContractCheckRefusal } from "@/lib/composability/contractSetting";
import { readTokenSymbolAndDecimals } from "@/lib/shared/tokenSymbolAndDecimals";

const setting = contractSetting("figaro.quote-token");

/** Name `address` as the quote token of `chainId` (the page's chain by
 *  default) in this browser; null clears it. Returns false when the value is
 *  not an address or storage refuses the write. */
export function writeQuoteTokenSetting(address: string | null, chainId?: number): boolean {
    return setting.write(address, chainId);
}

/** The quote token this browser names for the page's chain, or null. */
export function readQuoteTokenSetting(): `0x${string}` | null {
    return setting.read();
}

/** What the check of an address a party would name as its quote token
 *  found: a contract that answers `symbol()` and `decimals()`, with what it
 *  answered, or a refusal with the reason. An answer proves only that the
 *  contract answers. */
export type QuoteTokenCheck =
    | { status: "answers"; token: `0x${string}`; symbol: string; decimals: number }
    | ContractCheckRefusal;

/** Check `address` on the chain `publicClient` reads before a party names it
 *  as its quote token: it has code, and it answers `symbol()` and
 *  `decimals()`. A read that fails refuses, with the reason. */
export async function checkQuoteToken(
    publicClient: Pick<PublicClient, "readContract" | "getCode">,
    address: string,
): Promise<QuoteTokenCheck> {
    const at = await checkContractCode(publicClient, address);
    if (at.status === "refused") return at;
    const token = at.address;
    try {
        return { status: "answers", token, ...(await readTokenSymbolAndDecimals(publicClient, token)) };
    } catch {
        return { status: "refused", reason: "This contract does not answer symbol() and decimals(), so it does not answer as a token." };
    }
}
