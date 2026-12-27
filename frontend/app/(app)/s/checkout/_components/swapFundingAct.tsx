/**
 * What the two pages that fund a bond through a swap derive beside the
 * funding panel (`SwapFundingPanel`): the buyer's checkout and the seller's
 * `/sign`. Each is written once here; the page supplies its own party, bond
 * and balance.
 */

import { fundingBlocksTheAct, type FundingAuthorization, type useSwapFunding } from "@/lib/composability/useSwapFunding";
import { marginBlocksTheAct, type FundingMarginField, type FundingMarginState } from "@/lib/composability/useFundingMargin";
import { hexEqual } from "@/lib/shared/evm";

/** The symbol of the chosen funding token among the candidates; empty with none chosen. */
export function fundingSymbolOf(candidates: readonly { address: string; symbol?: string }[], fundingToken: string | null): string {
    return candidates.find((t) => hexEqual(t.address, fundingToken))?.symbol ?? "";
}

/** Whether the act waits on the slippage margin of a chosen funding token. */
export function marginHolds(fundingToken: string | null, margin: FundingMarginState): boolean {
    return !!fundingToken && marginBlocksTheAct(margin);
}

/** The funding request the commit flow takes for a chosen funding token
 *  (`BuyerFundingRequest`, `SellerFundingRequest`): the token, the margin the
 *  party set when it stands, and what the party has authorized Permit2 to
 *  pull when that is read. Undefined with no token chosen. */
export function fundingRequestOf(
    fundingToken: `0x${string}` | null,
    margin: Pick<FundingMarginState, "bps">,
    allowance: bigint | undefined,
): { inputToken: `0x${string}`; slippageBps?: number; approvedInput?: bigint } | undefined {
    if (!fundingToken) return undefined;
    return {
        inputToken: fundingToken,
        ...(margin.bps !== null ? { slippageBps: margin.bps } : {}),
        ...(allowance !== undefined ? { approvedInput: allowance } : {}),
    };
}

/** Whether a read balance is below the bond. False while either is unknown. */
export function shortOfBond(balance: bigint | undefined | null, bond: bigint | null): boolean {
    return balance !== undefined && balance !== null && bond !== null && balance < bond;
}

/** What the party must lock less what it holds, for `SwapFundingPanel`'s
 *  `shortfall`: null unless the balance is read, below the bond, and the
 *  token's decimals have answered. */
export function bondShortfall(
    balance: bigint | undefined | null,
    bond: bigint | null,
    decimals: number | undefined,
): { amount: bigint; decimals: number } | null {
    if (balance === undefined || balance === null || bond === null || decimals === undefined || balance >= bond) return null;
    return { amount: bond - balance, decimals };
}

/** What `SwapFundingPanel` is handed from the page's funding and its margin:
 *  the candidates and the chosen one, and where it stands with Permit2
 *  against the swap's maximum input, with the act that authorizes it. */
export function fundingPanelProps(
    swapFunding: ReturnType<typeof useSwapFunding>,
    margin: FundingMarginField,
    beforeAuthorize: () => Promise<void>,
) {
    return {
        candidates: swapFunding.candidates,
        fundingToken: swapFunding.fundingToken,
        onSelect: swapFunding.setFundingToken,
        authorization: swapFunding.authorizationFor(margin.maxInput),
        onAuthorize: () => void swapFunding.authorize(margin.maxInput, beforeAuthorize),
        authorizeCall: swapFunding.authorizeCall(margin.maxInput),
        margin,
    };
}

/** The act button's label while the funding gate holds it, in the gate's
 *  order of precedence; null when the gate holds nothing. */
export function fundingActLabel(authorization: FundingAuthorization, marginHeld: boolean): string | null {
    if (authorization === "needed") return "Authorize the funding token first";
    if (fundingBlocksTheAct(authorization)) return "Checking the funding authorization…";
    return marginHeld ? "Fix the slippage margin first" : null;
}

/** The line a failed Permit2 authorization leaves: `refusal` where it was
 *  not sent, else what the wallet or the chain did. */
export function FundingAuthorizeFailedLine({ refusal }: { refusal?: string | null }) {
    return (
        <p className="text-error-fg text-xs" data-testid="funding-authorize-error">
            {refusal ?? "The funding token was not authorized: the wallet refused it or the transaction reverted."}
        </p>
    );
}
