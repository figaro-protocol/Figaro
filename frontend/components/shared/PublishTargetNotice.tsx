"use client";

import Link from "@/components/shared/Link";
import { useMounted } from "@/lib/shared/useMounted";
import { activePublishTarget } from "@/lib/shared/ipfsService";
import { OWN_ENDPOINTS_HREF, isOwnEndpointsPath } from "@/lib/shared/userEndpoints";

/**
 * The one line a publishing page shows when this browser cannot publish: no
 * build carries a pinning account, so a publish has nowhere to go until the
 * user names its own node or service, and a service that pins addresses needs
 * a node beside it (`activePublishTarget`). It offers the setting. Renders
 * nothing before mount (the setting lives in this browser's storage), nothing
 * once this browser can publish, and nothing on the setting's own pages,
 * where the form is the offer.
 */
/** Whether this page is the setting itself (read after mount, from the URL). */
function onSettingPage(): boolean {
    return isOwnEndpointsPath(window.location.pathname);
}

export function PublishTargetNotice({ className = "" }: { className?: string }) {
    const mounted = useMounted();
    const target = mounted && !onSettingPage() ? activePublishTarget() : null;
    if (!target || !("refused" in target)) return null;
    const refusal = target.refused;
    return (
        <p className={`text-sm text-ink-muted ${className}`} data-testid="publish-target-notice">
            {refusal}{" "}
            <Link href={OWN_ENDPOINTS_HREF} className="underline">
                Set one
            </Link>
            .
        </p>
    );
}
