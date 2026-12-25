/**
 * The one line a page shows in the place of a process design the SDK refuses
 * for what it holds (`getProcessDesignRefusal`,
 * `lib/registries/useAgreementRegistry.ts`): the design's key and the SDK's
 * reason.
 *
 * A refusal is an answer about the document, which its key covers whole, so
 * it is final: the line is never the one of a read that failed
 * (`NetworkReadFailedNotice`), it offers no second read, and the page that
 * shows it offers no order under the design.
 */
import { processDesignRefusedText } from "@/lib/registries/useAgreementRegistry";

export interface ProcessDesignRefusedNoticeProps {
    /** The refused process design's hash. */
    processDesignHash: string;
    /** The SDK's reason (`ProcessDesignRefusedError`'s message). */
    reason: string;
    /** The line's test id. */
    testId: string;
}

export function ProcessDesignRefusedNotice({ processDesignHash, reason, testId }: ProcessDesignRefusedNoticeProps) {
    return (
        <p role="status" className="text-sm text-error-fg break-all" data-testid={testId}>
            {processDesignRefusedText(processDesignHash, reason)}
        </p>
    );
}
