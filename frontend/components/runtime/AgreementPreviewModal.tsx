"use client";

/**
 * AgreementPreviewModal — the confirm gate's modal, for both the SIGN and
 * the COMMIT step of a Commitment.
 *
 * Threat-model 🟡 Priority 4 (UI ↔ MetaMask injection). The wallet prompt
 * shows every field of the typed commitment (sign) or an opaque transaction
 * (commit); the checkoutHash among those fields is only a fingerprint.
 * This modal renders the human-readable agreement terms — the shared
 * `AgreementReview` — next to the hash so the user can verify "the hash
 * I'm about to bind to corresponds to the agreement in front of me"
 * before delegating to the wallet.
 *
 * Consumers should not import this directly — it's rendered by the
 * `<CommitmentSignPreviewProvider>` against the confirm gate in
 * `orderPreview`. To gate a sign flow, call
 * `requestSignConfirmation(commitment, agreement)` from your async path;
 * to gate a broadcast, call `requestCommitConfirmation(commitment, agreement)`;
 * the provider opens this modal and resolves your promise on confirm/cancel.
 */

import { useCallback, useEffect, useState } from "react";
import type { Commitment, Agreement } from "@figaro-protocol/sdk";
import { ModalChrome } from "@/components/ui/ModalChrome";
import { Button } from "@/components/ui/Button";
import { AgreementReview } from "@/components/runtime/AgreementReview";
import type { ConfirmationIntent, SwapConfirmationDetails } from "@/lib/checkout/orderPreview";
import { feeInEther, type BatchPathCost, type OrderFeeConfirmation } from "@/lib/fee/orderFee";
import useTokenBalance from "@/lib/core/useTokenBalance";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import { useTokenSymbol } from "@/hooks/useTokenSymbol";
import { tokenFigure } from "@/lib/shared/utils";
import { signedFieldRows } from "@/lib/checkout/signedCommitmentFields";
import { formatSlippagePercent } from "@/lib/composability/swapVenue";

interface Props {
    commitment: Commitment;
    agreement: Agreement | null;
    intent: ConfirmationIntent;
    /** Present when this order's bond is swap-funded — surfaced so the party
     *  reviews the swap's maxInput on the Figaro side, not only in the wallet's
     *  native Permit2 prompt. */
    swap?: SwapConfirmationDetails | null;
    /** The legs already signed that the send carries (a buyer's leg relayed
     *  with the order), each shown with its party, so every leg the send
     *  carries is reviewed in this confirm. */
    carriedSwaps?: readonly SwapConfirmationDetails[];
    /** The order fee, when this wallet sends the commit: shown with each
     *  recipient and how its address was checked, and on the batch path with
     *  what the relay's operator draws. */
    fee?: OrderFeeConfirmation | null;
    onConfirm: () => void;
    onCancel: () => void;
}

const INTENT_COPY: Record<ConfirmationIntent, { eyebrow: string; lede: React.ReactNode; confirm: string }> = {
    sign: {
        eyebrow: "Review before signing",
        lede: (
            <>
                Your wallet will display every field of the commitment you sign, listed below
                with what each means. Verify the terms below match what you intend to sign.
            </>
        ),
        confirm: "Confirm & sign",
    },
    commit: {
        eyebrow: "Review before committing",
        lede: (
            <>
                This broadcasts the fully-signed commitment on-chain and locks both
                parties&apos; bonds. Verify the terms below match the agreement both
                parties signed.
            </>
        ),
        confirm: "Confirm & commit",
    },
};

/** The swap leg's figures, read-only: the margin was set in the funding-token
 *  chooser before the quote, so these are exactly what the party signs. The
 *  coordinator pulls the whole max input from the party through Permit2, so
 *  the party's balance of the input token is shown against it. `own` says
 *  whether the leg is the connected party's; a carried leg carries no margin.
 *  `onShown` reports whether the max input figure is on screen. */
function SwapLegFigures({ swap, own, onShown }: { swap: SwapConfirmationDetails; own: boolean; onShown: (shown: boolean) => void }) {
    const inputToken = swap.inputToken as `0x${string}`;
    const { read: balance } = useTokenBalance(inputToken, swap.party as `0x${string}`);
    // The figures are in the FUNDING token's units, read from the chain —
    // never the process token's. Until decimals() answers, no figure shows.
    const { decimals } = useTokenDecimals(inputToken);
    const { data: symbol } = useTokenSymbol(swap.inputToken);
    const figure = (value: bigint) => `${tokenFigure(value, decimals)}${typeof symbol === "string" && symbol ? ` ${symbol}` : ""}`;
    const shown = decimals !== undefined;
    useEffect(() => { onShown(shown); }, [shown, onShown]);
    return (
        <>
            <dl className="grid grid-cols-[110px_1fr] gap-y-1 text-sm">
                {decimals !== undefined && (
                    <>
                        <dt className="text-ink-muted">Max input</dt>
                        <dd className="text-ink-primary" data-testid="preview-swap-max-input">
                            <span className="font-mono text-xs">{figure(swap.maxInput)}</span>
                        </dd>
                    </>
                )}
                {swap.slippageBps !== undefined && (
                    <>
                        <dt className="text-ink-muted">Slippage margin</dt>
                        <dd className="text-ink-primary" data-testid="preview-swap-margin">
                            {formatSlippagePercent(swap.slippageBps)}%
                        </dd>
                    </>
                )}
                {!own && (
                    <>
                        <dt className="text-ink-muted">Signed by</dt>
                        <dd className="font-mono text-xs text-ink-primary break-all">{swap.party}</dd>
                    </>
                )}
                {balance.status === "present" && decimals !== undefined && (
                    <>
                        <dt className="text-ink-muted">{own ? "Your balance" : "Its balance"}</dt>
                        <dd className="text-ink-primary" data-testid="preview-swap-balance">
                            <span className="font-mono text-xs">{figure(balance.value)}</span>
                        </dd>
                    </>
                )}
                <dt className="text-ink-muted">From token</dt>
                <dd className="font-mono text-xs text-ink-primary break-all">{swap.inputToken}</dd>
                <dt className="text-ink-muted">Into</dt>
                <dd className="font-mono text-xs text-ink-primary break-all">{swap.currency}</dd>
            </dl>
            {balance.status === "present" && balance.value < swap.maxInput && (
                <p role="alert" className="mt-2 text-sm text-error-fg" data-testid="preview-swap-balance-short">
                    {own ? "Your balance" : "Its balance"} is below the max input, so this commit will fail.
                </p>
            )}
        </>
    );
}

const FEE_ROLE_NAME = { designer: "Designer", dao: "DAO", founder: "Founder" } as const;

/** How long an allowance stands, in words: whole minutes, rounded up. */
const inMinutes = (secs: number) => `${Math.ceil(secs / 60)} minutes`;

/** What an order on the batch path pays: the fee and the order's share of
 *  the batch's gas, drawn by the relay's operator from this wallet with the
 *  allowance it is asked for next, or paid by an operator that is a party of
 *  the order from its own account. */
function BatchFeeText({ feeWei, batch }: { feeWei: bigint; batch: BatchPathCost }) {
    const fee = <span className="font-mono text-xs" data-testid="preview-order-fee-total">{feeInEther(feeWei)}</span>;
    const gasShare = <span className="font-mono text-xs" data-testid="preview-order-gas-share">{feeInEther(batch.gasShareWei)}</span>;
    return (
        <div className="text-sm text-ink-body mb-2 space-y-2" data-testid="preview-order-fee-batch">
            {batch.allowanceWei === null ? (
                <p data-testid="preview-order-fee-operator-pays">
                    The relay&apos;s operator{" "}
                    <span className="font-mono text-xs text-ink-primary break-all">{batch.operator}</span>{" "}
                    is a party of this order, so it pays this fee from its own account in the transaction
                    that lands the order, and no allowance is asked of a wallet: a third of the gas this
                    order&apos;s commit and resolve would take on the direct path, about {fee} at the current
                    base fee. The order&apos;s share of the batch&apos;s gas is the operator&apos;s too, at most{" "}
                    {gasShare} at that base fee. Both are worked out again when the batch lands.
                </p>
            ) : (
                <p>
                    The relay&apos;s operator draws this fee from your wallet in the transaction that lands
                    your order: a third of the gas this order&apos;s commit and resolve would take on the
                    direct path, about {fee} at the current base fee. It also draws the order&apos;s share of
                    the batch&apos;s gas, at most {gasShare} at that base fee. Both are worked out again when
                    the batch lands.
                </p>
            )}
            {batch.allowanceWei !== null && (
                <p>
                    After you sign, your wallet asks you to allow the operator{" "}
                    <span className="font-mono text-xs text-ink-primary break-all">{batch.operator}</span>{" "}
                    to draw up to{" "}
                    <span className="font-mono text-xs" data-testid="preview-order-allowance">{feeInEther(batch.allowanceWei)}</span>{" "}
                    for the next {inMinutes(batch.landingSecs)}, which leaves room for the base fee to rise. You
                    can change it there. The relay does not take an order the allowance does not cover.
                </p>
            )}
            <p>
                60% of the fee goes to the designer of the order&apos;s process design, 30% to the DAO
                and 10% to the founder. A designer or founder whose address refuses ETH has its share
                sent to the DAO.
            </p>
        </div>
    );
}

/** The order fee: the total, each share with its recipient, and how the page
 *  checked each recipient's address. */
function OrderFeeSection({ fee }: { fee: OrderFeeConfirmation }) {
    return (
        <section className="mt-5 border-t border-default pt-4" data-testid="preview-order-fee">
            <h3 className="text-xs font-semibold text-ink-muted mb-2">
                Order fee
            </h3>
            {fee.batch ? <BatchFeeText feeWei={fee.feeWei} batch={fee.batch} /> : <p className="text-sm text-ink-body mb-2">
                This site sends a fee with the commit, in the same transaction: a third of the
                gas of this order&apos;s commit and resolve at the current base fee, about{" "}
                <span className="font-mono text-xs" data-testid="preview-order-fee-total">{feeInEther(fee.feeWei)}</span>.
                It is worked out again from the base fee when the transaction is sent. 60% goes
                to the designer of the order&apos;s process design, 30% to the DAO and 10% to the
                founder. A designer or founder whose address refuses ETH has its share sent to the
                DAO.
            </p>}
            <dl className="grid grid-cols-[110px_1fr] gap-y-2 text-sm">
                {fee.checks.map((check) => {
                    const share = fee.shares.find((s) => s.role === check.role);
                    return (
                        <div key={check.role} className="contents" data-testid={`preview-order-fee-${check.role}`}>
                            <dt className="text-ink-primary">{FEE_ROLE_NAME[check.role]}</dt>
                            <dd className="text-ink-body">
                                {share && <span className="font-mono text-xs">{feeInEther(share.value)}</span>}
                                {check.address && <span className="block font-mono text-xs text-ink-primary break-all">{check.address}</span>}
                                <span className="block text-xs text-ink-muted">{check.how}</span>
                            </dd>
                        </div>
                    );
                })}
            </dl>
        </section>
    );
}

export function AgreementPreviewModal({ commitment, agreement, intent, swap, carriedSwaps = [], fee = null, onConfirm, onCancel }: Props) {
    const copy = INTENT_COPY[intent];
    // Confirm opens the wallet for every leg's max input, so it waits until
    // each leg's figure is on screen; a figure that cannot be read keeps it
    // disabled, and the party can only cancel.
    const [shown, setShown] = useState<Record<string, boolean>>({});
    const markShown = useCallback((key: string, value: boolean) =>
        setShown((prev) => (prev[key] === value ? prev : { ...prev, [key]: value })), []);
    const markOwnShown = useCallback((value: boolean) => markShown("own", value), [markShown]);
    const legKeys = [...(swap ? ["own"] : []), ...carriedSwaps.map((_, i) => `carried-${i}`)];
    const figuresShown = legKeys.every((key) => shown[key] === true);

    return (
        <ModalChrome
            onClose={onCancel}
            aria-labelledby="agreement-preview-title"
            data-testid="agreement-preview-modal"
            panelClassName="bg-paper rounded-lg shadow-xl max-w-2xl w-full max-h-[90vh] overflow-hidden flex flex-col"
        >
                {/* Header */}
                <div className="px-6 py-4 border-b border-default bg-subtle">
                    <p className="text-xs font-semibold text-ink-muted mb-1">
                        {copy.eyebrow}
                    </p>
                    <h2 id="agreement-preview-title" className="text-lg font-semibold text-ink-primary">
                        Agreement preview
                    </h2>
                    <p className="text-sm text-ink-body mt-1">
                        {copy.lede}
                    </p>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto px-6 py-4">
                    <AgreementReview commitment={commitment} agreement={agreement} />
                    {intent === "sign" && (
                        <section className="mt-5 border-t border-default pt-4" data-testid="preview-wallet-fields">
                            <h3 className="text-xs font-semibold text-ink-muted mb-2">
                                What your wallet shows
                            </h3>
                            <dl className="grid grid-cols-[150px_1fr] gap-y-2 text-sm">
                                {signedFieldRows().map((row) => (
                                    <div key={row.name} className="contents" data-testid={`preview-wallet-field-${row.name}`}>
                                        <dt className="font-mono text-xs text-ink-primary">{row.name}</dt>
                                        <dd className="text-ink-body">{row.meaning}</dd>
                                    </div>
                                ))}
                            </dl>
                        </section>
                    )}
                    {swap && (
                        <section className="mt-5 border-t border-default pt-4" data-testid="preview-swap">
                            <h3 className="text-xs font-semibold text-ink-muted mb-2">
                                Swap-funded bond
                            </h3>
                            <p className="text-sm text-ink-body mb-2">
                                Your bond is funded by swapping another token into the process
                                currency. You are also authorizing a Permit2 transfer of up to
                                the amount below — your wallet will show it as a second signature.
                            </p>
                            <SwapLegFigures swap={swap} own onShown={markOwnShown} />
                        </section>
                    )}
                    {carriedSwaps.map((carried, i) => (
                        <section key={`carried-${i}`} className="mt-5 border-t border-default pt-4" data-testid="preview-carried-swap">
                            <h3 className="text-xs font-semibold text-ink-muted mb-2">
                                Swap-funded bond, already signed
                            </h3>
                            <p className="text-sm text-ink-body mb-2">
                                This send also carries a swap the party below signed earlier. The
                                coordinator pulls up to the max input from that party through Permit2
                                and swaps it into the process currency.
                            </p>
                            <SwapLegFigures swap={carried} own={false} onShown={(value) => markShown(`carried-${i}`, value)} />
                        </section>
                    ))}
                    {fee && <OrderFeeSection fee={fee} />}
                </div>

                {/* Footer */}
                <div className="px-6 py-4 border-t border-default bg-subtle flex justify-end gap-3">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={onCancel}
                        data-testid="preview-cancel"
                        className="border-default text-ink-body font-semibold"
                    >
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        onClick={onConfirm}
                        disabled={!figuresShown}
                        data-testid="preview-confirm"
                        className="font-semibold"
                        autoFocus
                    >
                        {copy.confirm}
                    </Button>
                </div>
        </ModalChrome>
    );
}
