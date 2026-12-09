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
import { Button } from "@/components/ui/Button";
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
            return (
                <div className="space-y-1" data-testid="answer-destination" data-destination="failed">
                    <p className="text-xs text-warning-fg">
                        {buyerName}&apos;s member profile could not be read, so it is not known where your answer would go.
                        Nothing is signed or sent until it is read.
                    </p>
                    <Button size="sm" variant="secondary" onClick={onRetry} data-testid="answer-destination-retry">
                        Read again
                    </Button>
                </div>
            );
        case "no-key":
            return (
                <div className="space-y-1" data-testid="answer-destination" data-destination="no-key">
                    <p className="text-xs text-warning-fg">
                        Your answer is not sent: {buyerName} must publish its sealing key in its member profile first.
                    </p>
                    <Button size="sm" variant="secondary" onClick={onRetry} data-testid="answer-destination-retry">
                        Read again
                    </Button>
                </div>
            );
        case "unbound-key":
            return (
                <div className="space-y-1" data-testid="answer-destination" data-destination="unbound-key">
                    <p className="text-xs text-warning-fg">
                        Your answer is not sent: the sealing key {buyerName}&apos;s profile names is not signed by its wallet,
                        so it may not be {buyerName}&apos;s. {buyerName} must publish its key again, signed.
                    </p>
                    <Button size="sm" variant="secondary" onClick={onRetry} data-testid="answer-destination-retry">
                        Read again
                    </Button>
                </div>
            );
    }
}
