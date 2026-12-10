"use client";

import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { useMounted } from "@/lib/shared/useMounted";
import { checkQuoteToken, readQuoteTokenSetting, writeQuoteTokenSetting, type QuoteTokenCheck } from "@/lib/composability/quoteTokenSetting";
import { useContractSettingForm, type ContractSettingFormArgs } from "@/lib/composability/useContractSettingForm";

/** What the visitor is told before a token is accepted, in this order. */
const BEFORE_NAMING = [
    "At checkout this site then shows, beside the payment, what the swap venue of your swap coordinator quotes for buying the payment's amount with this token.",
    "The figure is one venue's quote at one moment. It is not what the payment is worth, and nothing is paid in this token.",
    "It is shown for the payment only, never for a bond, which is refunded when the buyer resolves.",
    "When the venue gives no price for the pair, or a read fails, nothing is shown.",
    "This page checks only that the address has code on this chain and answers symbol() and decimals().",
    "The setting is kept in this browser only, one token per chain. Clearing it removes the quote.",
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
 * payment in, on the page's chain (`quoteTokenSetting.ts`). It follows the
 * swap coordinator's card (`SwapCoordinatorSetting`): what naming the token
 * does is said before an address is accepted, the page checks the address
 * on the chain (`checkQuoteToken`), a refusal shows its reason, and a token
 * that answers is shown with its symbol before it is named. Nothing is
 * defaulted: with no setting the checkout shows no quote.
 */
export function QuoteTokenSetting() {
    const mounted = useMounted();
    const form = useContractSettingForm(QUOTE_TOKEN_FORM);
    const { check, named } = form;

    // The setting lives in this browser's storage: nothing renders before mount.
    if (!mounted) return null;

    return (
        <Card className="p-6 space-y-3" data-testid="quote-token-setting">
            <h2 className="text-sm font-semibold text-ink-heading">A token to quote the payment in</h2>
            {named ? (
                <p className="text-xs text-ink-body" data-testid="quote-token-current">
                    The checkout quotes the payment in the token at{" "}
                    <span className="font-mono break-all" data-testid="quote-token-current-address">{named}</span>
                    , named in this browser for this chain.
                </p>
            ) : (
                <p className="text-xs text-ink-body" data-testid="quote-token-current">
                    No token is named in this browser for this chain, so the checkout shows no quote of the payment.
                </p>
            )}
            {!form.editing && (
                <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={form.startEditing} data-testid="quote-token-change">
                        {named ? "Change" : "Name a token"}
                    </Button>
                    {named && (
                        <Button type="button" size="sm" variant="outline" onClick={form.clear} data-testid="quote-token-clear">
                            Clear
                        </Button>
                    )}
                </div>
            )}
            {form.editing && (
                <div className="space-y-2" data-testid="quote-token-form">
                    <ol className="list-decimal pl-5 space-y-1 text-xs text-ink-body" data-testid="quote-token-before">
                        {BEFORE_NAMING.map((line) => <li key={line}>{line}</li>)}
                    </ol>
                    <div className="flex items-center gap-2">
                        <Input
                            type="text"
                            value={form.draft}
                            onChange={(e) => form.type(e.target.value)}
                            placeholder="0x token"
                            data-testid="quote-token-input"
                            className="flex-1 rounded px-2 py-1 text-xs font-mono"
                        />
                        <Button type="button" size="sm" variant="outline" disabled={form.checking} onClick={() => void form.runCheck()} data-testid="quote-token-check">
                            {form.checking ? "Checking…" : "Check"}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={form.cancel} data-testid="quote-token-cancel">
                            Cancel
                        </Button>
                    </div>
                    {check?.status === "refused" && (
                        <p className="text-xs text-error-fg" data-testid="quote-token-refused">{check.reason}</p>
                    )}
                    {check?.status === "answers" && (
                        <div className="space-y-1 text-xs text-ink-body" data-testid="quote-token-answers">
                            <p>
                                The contract at{" "}
                                <span className="font-mono break-all">{check.token}</span>{" "}
                                answers as a token with the symbol{" "}
                                <span className="font-mono" data-testid="quote-token-answers-symbol">{check.symbol}</span>{" "}
                                and {check.decimals} decimals. That is all the page has checked.
                            </p>
                            <Button type="button" size="sm" variant="outline" onClick={form.accept} data-testid="quote-token-save">
                                Name this token
                            </Button>
                        </div>
                    )}
                </div>
            )}
        </Card>
    );
}
