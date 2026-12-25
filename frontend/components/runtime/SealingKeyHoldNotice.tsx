"use client";

/**
 * SealingKeyHoldNotice — the one rendering of a sealing-key hold: nothing
 * leaves because the counterparty's member profile could not be read,
 * publishes no sealing key, or publishes one its wallet did not sign. The
 * sentence is `sealingKeyHoldLine`. With `onRetry` the notice carries a "Read
 * again" button under the sentence; without it the notice is the sentence
 * alone, for a surface that has its own control to try again.
 */
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/shared/utils";
import { sealingKeyHoldLine, type SealingKeyHeld, type SealingKeyHold } from "@/lib/shared/sealingKeyHoldLine";

export function SealingKeyHoldNotice({
    hold, name, held, testId, destination, onRetry, retryTestId, centered = false, className,
}: {
    hold: SealingKeyHold;
    /** The counterparty as the surface shows it. */
    name: string;
    held: SealingKeyHeld;
    /** On the notice's outer element. */
    testId: string;
    /** `data-destination` on the outer element, where a surface keys on it. */
    destination?: string;
    /** Reads the profile again; omitted, no button is drawn. */
    onRetry?: () => void;
    retryTestId?: string;
    /** Centred under a centred column, the sentence held to a narrow measure. */
    centered?: boolean;
    /** Added to the sentence's paragraph. */
    className?: string;
}) {
    const line = sealingKeyHoldLine(hold, name, held);
    const lineClass = cn("text-xs text-warning-fg", centered && "text-center max-w-sm", className);
    if (!onRetry) {
        return <p className={lineClass} data-testid={testId} data-destination={destination}>{line}</p>;
    }
    return (
        <div className={centered ? "flex flex-col items-center gap-1" : "space-y-1"} data-testid={testId} data-destination={destination}>
            <p className={lineClass}>{line}</p>
            <Button size="sm" variant="secondary" onClick={onRetry} data-testid={retryTestId}>
                Read again
            </Button>
        </div>
    );
}
