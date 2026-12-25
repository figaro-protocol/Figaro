"use client";

/**
 * AnswerDestinationNotice — where a seller's answer to a draft or a quote
 * request would go, shown on `/sign` before the seller signs it. The
 * destination is read by `answerDestination` (`lib/data/handoff/sealedOrders.ts`):
 * the reply key the buyer signed into its order, the buyer's published
 * sealing key, no key (the answer is not sent until the buyer publishes one),
 * a published key the buyer's wallet did not sign (nothing goes to it), a
 * reply key whose signature was refused (no answer goes), or a failed read
 * of the buyer's profile (nothing goes until it is read). No answer goes
 * unsealed, and the page offers no choice to send one. Read-only.
 */
import { SealingKeyHoldNotice } from "@/components/runtime/SealingKeyHoldNotice";
import type { AnswerDestination } from "@/lib/data/handoff/sealedOrders";

export function AnswerDestinationNotice({
    destination, buyerName, onRetry,
}: {
    destination: AnswerDestination | "pending";
    buyerName: string;
    onRetry: () => void;
}) {
    switch (destination) {
        case "pending":
            return (
                <p className="text-xs text-ink-muted" role="status" data-testid="answer-destination" data-destination="pending">
                    Reading {buyerName}&apos;s member profile for where your answer goes.
                </p>
            );
        case "reply-key":
            return (
                <p className="text-xs text-ink-body" data-testid="answer-destination" data-destination="reply-key">
                    Your answer goes sealed to the reply key {buyerName} signed into this order.
                </p>
            );
        case "profile-key":
            return (
                <p className="text-xs text-ink-body" data-testid="answer-destination" data-destination="profile-key">
                    Your answer goes sealed to {buyerName}&apos;s published sealing key.
                </p>
            );
        case "reply-refused":
            return (
                <p className="text-xs text-error-fg" data-testid="answer-destination" data-destination="reply-refused">
                    The reply key in this order failed its signature check, so no answer can go to {buyerName}.
                </p>
            );
        case "failed":
        case "no-key":
        case "unbound-key":
            return (
                <SealingKeyHoldNotice
                    hold={destination === "failed" ? "read-failed" : destination}
                    name={buyerName}
                    held="answer"
                    testId="answer-destination"
                    destination={destination}
                    onRetry={onRetry}
                    retryTestId="answer-destination-retry"
                />
            );
    }
}
