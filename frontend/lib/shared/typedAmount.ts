import { listedPriceInSmallestUnit } from "@figaro-protocol/sdk";

/** A typed amount a party can send, in base units: null while the token's `decimals()` is unread,
 *  and when the text is no amount the token carries exactly (`listedPriceInSmallestUnit`, the rule
 *  a catalog price is read by: never rounded) or is zero. */
export function parseSendableToken(typed: string, decimals: number | undefined): bigint | null {
    if (decimals === undefined) return null;
    const amount = listedPriceInSmallestUnit(typed.trim(), decimals);
    return amount !== null && amount > 0n ? amount : null;
}

/** What to tell a party whose typed amount `parseSendableToken` refuses. Null when there is nothing
 *  to say: nothing typed, the token's `decimals()` unread, or an amount it accepts. */
export function typedAmountRefusal(typed: string, decimals: number | undefined): string | null {
    if (typed.trim() === "" || decimals === undefined || parseSendableToken(typed, decimals) !== null) return null;
    return `Enter an amount above zero, such as "180" or "0.25", with at most ${decimals} decimal places and no separators.`;
}
