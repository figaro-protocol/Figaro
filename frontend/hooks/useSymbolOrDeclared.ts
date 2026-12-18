"use client";

import { hexEqual } from "@/lib/shared/evm";
import { useTokenSymbol } from "@/hooks/useTokenSymbol";

/** The symbol a price in `token` is shown with: the token's own, else the one its seller declared
 *  beside it, else empty. Never another token's. */
export function useSymbolOrDeclared(
    token: string | undefined,
    declared: readonly { address: string; symbol?: string }[] | undefined,
): string {
    const { data } = useTokenSymbol(token ?? "");
    return data ?? (token ? declared?.find((t) => hexEqual(t.address, token))?.symbol : undefined) ?? "";
}
