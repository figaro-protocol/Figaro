"use client";

import { useTokenSymbol } from "@/hooks/useTokenSymbol";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import { tokenFigureWithSymbol } from "@/lib/shared/utils";

/** An amount of `token` as its exact figure, in the decimals and the symbol
 *  read from the token's own contract (`tokenFigureWithSymbol`), and those
 *  decimals, undefined until read. */
export function useTokenFigure(token: `0x${string}` | undefined) {
    const { decimals } = useTokenDecimals(token);
    const { data: symbol } = useTokenSymbol(token ?? "");
    return { decimals, figure: (amount: bigint) => tokenFigureWithSymbol(amount, decimals, symbol) };
}
