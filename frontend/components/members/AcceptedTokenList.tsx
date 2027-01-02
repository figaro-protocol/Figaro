"use client";

import { useTokenSymbol } from "@/hooks/useTokenSymbol";
import { nameOrShortHex } from "@/lib/shared/formatHex";
import type { SellerAcceptedToken } from "@/lib/registries/sellerAcceptedTokens";

/** A token accepted only through a bound process design's pin: named by the
 *  token's own `symbol()`, else by its address — never by a symbol nobody
 *  read. */
function PinnedTokenName({ address }: { address: string }) {
    const { data: symbol } = useTokenSymbol(address);
    return (
        <span title={address} data-testid="accepted-token-pinned">
            {nameOrShortHex(symbol, address)}
        </span>
    );
}

/**
 * The seller's accepted set (`useSellerAcceptedTokens`), comma-separated: a
 * declared token by the symbol the seller wrote, a pinned one by the token's
 * own symbol. Renders nothing for an empty set.
 */
export function AcceptedTokenList({ tokens }: { tokens: readonly SellerAcceptedToken[] }) {
    if (tokens.length === 0) return null;
    return (
        <>
            {tokens.map((t, i) => (
                <span key={t.address.toLowerCase()}>
                    {i > 0 && ", "}
                    {t.pinned ? <PinnedTokenName address={t.address} /> : t.symbol}
                </span>
            ))}
        </>
    );
}
