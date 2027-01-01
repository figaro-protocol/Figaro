"use client";

import { ContractSettingCard, KEPT_IN_THIS_BROWSER } from "@/components/runtime/ContractSettingCard";
import { checkQuoteToken, readQuoteTokenSetting, writeQuoteTokenSetting, type QuoteTokenCheck } from "@/lib/composability/quoteTokenSetting";
import type { ContractSettingFormArgs } from "@/lib/composability/useContractSettingForm";

/** What the visitor is told before a token is accepted, in this order. */
const BEFORE_NAMING = [
    "At checkout this site then shows, beside the payment, what the swap venue of your swap coordinator quotes for buying the payment's amount with this token.",
    "The figure is one venue's quote at one moment. It is not what the payment is worth, and nothing is paid in this token.",
    "It is shown for the payment only, never for a bond, which is refunded when the buyer resolves.",
    "When the venue gives no price for the pair, or a read fails, nothing is shown.",
    "This page checks only that the address has code on this chain and answers symbol() and decimals().",
    `${KEPT_IN_THIS_BROWSER} It names one token per chain, and clearing it removes the quote.`,
] as const;

/** The role's own read, write and check, for the card's form. */
const QUOTE_TOKEN_FORM: ContractSettingFormArgs<Extract<QuoteTokenCheck, { status: "answers" }>> = {
    read: readQuoteTokenSetting,
    write: writeQuoteTokenSetting,
    check: checkQuoteToken,
    addressOf: (answer) => answer.token,
};

/**
 * QuoteTokenSetting — the token this browser has the checkout quote the
 * payment in, on the page's chain (`quoteTokenSetting.ts`), named through
 * `ContractSettingCard`. With no setting the checkout shows no quote.
 */
export function QuoteTokenSetting() {
    return (
        <ContractSettingCard
            testId="quote-token"
            title="A token to quote the payment in"
            form={QUOTE_TOKEN_FORM}
            noun="token"
            placeholder="0x token"
            before={BEFORE_NAMING}
            current={(named) => named
                ? <>The checkout quotes the payment in the token at {named}, named in this browser for this chain.</>
                : "No token is named in this browser for this chain, so the checkout shows no quote of the payment."}
            answer={(token) => (
                <p>
                    The contract at{" "}
                    <span className="font-mono break-all">{token.token}</span>{" "}
                    answers as a token with the symbol{" "}
                    <span className="font-mono" data-testid="quote-token-answers-symbol">{token.symbol}</span>{" "}
                    and {token.decimals} decimals. That is all the page has checked.
                </p>
            )}
        />
    );
}
