import { PublishTargetNotice } from "@/components/shared/PublishTargetNotice";
import { NO_PUBLISH_TARGET_LINE } from "@/lib/shared/ipfsService";

/** Why a publish failed. A browser with nowhere to publish gets the line that
 *  offers the setting; any other failure shows its own words. */
export function PublishError({ error, className, testId }: { error: string | null; className: string; testId?: string }) {
    if (!error) return null;
    if (error === NO_PUBLISH_TARGET_LINE) return <PublishTargetNotice className={className} />;
    return <p className={`${className} text-error-fg`} data-testid={testId}>{error}</p>;
}
