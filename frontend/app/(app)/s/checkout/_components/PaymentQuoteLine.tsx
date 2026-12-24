"use client";

import { useState } from "react";
import { usePublicClient } from "wagmi";
import { useTokenSymbol } from "@/hooks/useTokenSymbol";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import { useMounted } from "@/lib/shared/useMounted";
import { tokenFigure } from "@/lib/shared/utils";
import { readQuoteTokenSetting } from "@/lib/composability/quoteTokenSetting";
import { quotePaymentInToken } from "@/lib/composability/swapFunding";
import { readNetwork } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";

/**
 * PaymentQuoteLine — beside the payment at checkout, what one swap venue
 * quotes now for buying exactly the payment's amount of the process's token
 * with the token this browser names on `/endpoints` (`quoteTokenSetting.ts`).
 * The venue is the router of the swap coordinator the page already reads
 * (`router`); the quote is its exact-output quote (`quotePaymentInToken`).
 * The quote token's symbol and decimals are read from the token itself.
 *
 * It is a quote, named with the kind of venue its router answered as
 * (`detectSwapVenue`, as the listed-price line names it) and the router, and never the payment's
 * worth. It is shown for the payment only, never for a bond. Nothing is shown
 * with no token named, when the payment's token is the quote token, with no
 * router, while a read is in flight, when the venue gives no price, or when a
 * read fails: no dash, no zero and no stand-in.
 */
export function PaymentQuoteLine({ token, amount, router }: {
    /** The process's token. */
    token: `0x${string}` | null | undefined;
    /** The payment, in the process's token's own units. */
    amount: bigint | null;
    /** The router of the page's swap coordinator, or null while it is unread. */
    router: `0x${string}` | null | undefined;
}) {
    const mounted = useMounted();
    const publicClient = usePublicClient();
    const [quoteToken] = useState<`0x${string}` | null>(() => readQuoteTokenSetting());
    const { data: symbol } = useTokenSymbol(quoteToken ?? "");
    const { decimals } = useTokenDecimals(quoteToken ?? undefined);
    const key = token && quoteToken && router && amount !== null ? `${token}|${quoteToken}|${router}|${amount}` : null;
    // The key carries every input the quote reads, and the client is keyed
    // by its chain: the wallet library keeps one client per chain. A quote
    // whose read failed is `failed`, and shows nothing.
    const read = useNetworkRead(
        key && publicClient && token && quoteToken && router && amount !== null ? [key, publicClient.chain?.id] : null,
        () => readNetwork("payment quote", () => quotePaymentInToken(publicClient as NonNullable<typeof publicClient>, router as `0x${string}`, {
            token: token as `0x${string}`,
            amount: amount as bigint,
            quoteToken: quoteToken as `0x${string}`,
        })),
    );

    if (!mounted || read.status !== "present" || !read.value) return null;
    if (typeof symbol !== "string" || symbol === "" || decimals === undefined) return null;
    const quote = read.value;
    return (
        <p className="text-[11px] text-ink-muted leading-relaxed" data-testid="checkout-payment-quote">
            Quote: buying the payment&apos;s amount with{" "}
            <span className="font-mono" data-testid="checkout-payment-quote-symbol">{symbol}</span>{" "}
            takes about{" "}
            <span className="tabular-nums" data-testid="checkout-payment-quote-figure">{tokenFigure(quote.amount, decimals)}</span>{" "}
            {symbol}, as quoted now by the {quote.source.venue} venue at{" "}
            <span className="font-mono break-all" data-testid="checkout-payment-quote-router">{quote.source.router}</span>.
            This site shows it because this browser names {symbol} on its endpoints page; it is one venue&apos;s quote,
            not the payment&apos;s worth.
        </p>
    );
}
