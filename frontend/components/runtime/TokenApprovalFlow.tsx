// Payment Authorization Component - Handles payment authorization before order creation

"use client";

import { useState, useEffect, useEffectEvent } from "react";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { useAccount } from "wagmi";
import { handleOrderSurfaceFailure } from "@/lib/shared/orderSurfaceActions";
import useBondToken from "@/lib/core/useBondToken";
import { tokenFigure } from "@/lib/shared/utils";
import { Button } from "@/components/ui/Button";
import { GasCostLine } from "@/components/runtime/GasCostLine";

interface TokenApprovalProps {
    tokenAddress: `0x${string}`;
    requiredAmount: bigint;
    onApprovalComplete: () => void;
    onCancel?: () => void;
    /** The bond arrives at commit from a funding leg (the coordinator's swap
     *  delivers the denomination in the transaction FigaroCore pulls it), so
     *  the balance is no gate: the allowance is what the pull needs. */
    fundedAtCommit?: boolean;
    /** The contract that pulls the bond: FigaroCore on the direct path, the
     *  batch verifier on the batch path (`pathContract`). Required: it is
     *  never defaulted, so the caller renders this flow once the path is known. */
    spender: `0x${string}`;
    /** Runs when the party asks to authorize, before the approval is sent; a
     *  throw sends none and is shown (the order's deadline, `/sign`). */
    beforeApprove?: () => Promise<void>;
}

export function TokenApprovalFlow({
    tokenAddress,
    requiredAmount,
    onApprovalComplete,
    onCancel,
    fundedAtCommit = false,
    spender,
    beforeApprove,
}: TokenApprovalProps) {
    const { address } = useAccount();
    const {
        decimals,
        balance: tokenBalance,
        allowance,
        needsApproval,
        approve,
        approveCall,
        isApprovePending,
        isApproveConfirming,
        isApproveError,
    } = useBondToken(tokenAddress, address, spender);

    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [completionSent, setCompletionSent] = useState(false);
    const [isHolding, setHolding] = useState(false);

    const balance = tokenBalance ?? 0n;
    const currentAllowance = allowance ?? 0n;
    const isChecking = !!address && (tokenBalance === undefined || allowance === undefined);
    const hasInsufficientBalance = !isChecking && !fundedAtCommit && balance < requiredAmount;
    const approved = !!address && !isChecking && !hasInsufficientBalance && !needsApproval(requiredAmount);
    const isApproving = isHolding || isApprovePending || isApproveConfirming;

    // `completionSent` follows `approved` during render; the parent is told
    // from an effect, once each time it turns true.
    if (approved && !completionSent) {
        setErrorMessage(null);
        setCompletionSent(true);
    } else if (!approved && completionSent) {
        setCompletionSent(false);
    }
    const notifyApprovalComplete = useEffectEvent(onApprovalComplete);
    useEffect(() => {
        if (completionSent) notifyApprovalComplete();
    }, [completionSent]);

    // `approve` never throws: a refused, failed or reverted approval arrives as
    // the hook's `isApproveError`, and it granted no allowance, so the error
    // entry names it rather than returning to the authorize step unexplained.
    // Set during render, on the render the error lands (`useDepsChanged`).
    const approveErrorChanged = useDepsChanged([isApproveError]);
    if (approveErrorChanged && isApproveError) {
        setErrorMessage("The authorization did not go through: the wallet refused it or the transaction reverted, so nothing was authorized.");
    }

    const handleApprove = async () => {
        try {
            setErrorMessage(null);
            setHolding(true);
            await beforeApprove?.();
            await approve(requiredAmount);
        } catch (error: unknown) {
            handleOrderSurfaceFailure(error, {
                failureMessage: "Failed to approve token",
                logLabel: "Approval error:",
                onError: (message) => setErrorMessage(message),
            });
        } finally {
            setHolding(false);
        }
    };

    if (!address) {
        return (
            <div className="bg-error/10 border border-error/30 rounded-lg p-4">
                <h3 className="text-lg font-semibold text-error-fg mb-2">Sign In Required</h3>
                <p className="text-error-fg mb-4">Sign in to place your order.</p>
                {onCancel && (
                    <Button variant="secondary" onClick={onCancel}>
                        Cancel
                    </Button>
                )}
            </div>
        );
    }

    if (isChecking) {
        return (
            <div className="bg-info/10 border border-info/30 rounded-lg p-4">
                <div className="flex items-center">
                    <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-info mr-3"></div>
                    <p className="text-info-fg">Checking payment status...</p>
                </div>
            </div>
        );
    }

    if (hasInsufficientBalance || errorMessage) {
        const message = hasInsufficientBalance
            ? `Insufficient balance. Required: ${tokenFigure(requiredAmount, decimals)}, Available: ${tokenFigure(balance, decimals)}`
            : errorMessage;

        return (
            <div className="bg-error/10 border border-error/30 rounded-lg p-4">
                <h3 className="text-lg font-semibold text-error-fg mb-2">Error</h3>
                <p className="text-error-fg mb-4">{message}</p>
                <div className="flex gap-3">
                    {!hasInsufficientBalance && (
                        <Button variant="destructive" onClick={() => setErrorMessage(null)}>
                            Retry
                        </Button>
                    )}
                    {onCancel && (
                        <Button variant="secondary" onClick={onCancel}>
                            Cancel
                        </Button>
                    )}
                </div>
            </div>
        );
    }

    if (!approved) {
        return (
            <div className="bg-warning/10 border border-warning/30 rounded-lg p-4">
                <h3 className="text-lg font-semibold text-warning-fg mb-2">Payment Authorization Needed</h3>
                <p className="text-warning-fg mb-4">
                    Authorize Figaro to hold your bond for this order.
                </p>
                <div className="space-y-2 mb-4 text-sm text-warning-fg">
                    <p>• Bond: {tokenFigure(requiredAmount, decimals)}</p>
                    <p>• This exact amount will be authorized — nothing more.</p>
                </div>
                {/* The action is the filled-sumi default, not an amber fill:
                    white on `warning` measures 3.97:1, and `Button.tsx` keeps
                    amber from under white text. Amber stays on the surround. */}
                <div className="flex gap-3">
                    <Button onClick={handleApprove} disabled={isApproving}>
                        {isApproving ? "Authorizing..." : "Authorize Payment"}
                    </Button>
                    {onCancel && (
                        <Button variant="secondary" onClick={onCancel} disabled={isApproving}>
                            Cancel
                        </Button>
                    )}
                </div>
                <div className="mt-2">
                    <GasCostLine call={approveCall(requiredAmount)} testId="approval-gas-cost" />
                </div>
            </div>
        );
    }

    // Approved - show success message
    return (
        <div className="bg-success/10 border border-success/30 rounded-lg p-4">
            <div className="flex items-center">
                <svg
                    className="w-5 h-5 text-success mr-3"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                >
                    <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M5 13l4 4L19 7"
                    />
                </svg>
                <p className="text-success-fg font-medium">Payment authorized — ready to place order</p>
            </div>
        </div>
    );
}
