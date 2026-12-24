import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import type { UnreadState } from "@/lib/shared/networkRead";

/** The frame of a page whose subject could not be shown: the read's notice,
 *  the loading heading, or the line that says the subject does not exist. */
export const PAGE_UNREAD_FRAME = "container mx-auto px-6 py-16 max-w-3xl";

/** The eyebrow above such a page's heading or line. */
export function PageEyebrow({ children }: { children: string }) {
    return <p className="text-xs font-semibold text-ink-muted mb-3">{children}</p>;
}

/**
 * PageUnread — what a page whose subject rides in its address (a seller, a
 * process) shows in the place of the whole page while the read it rests on
 * is not present:
 *
 *  - `failed`: the one line that says the network could not be read
 *    (`NetworkReadFailedNotice`), never "not found" and never an empty page;
 *  - `absent` (the read answered with nothing to read): nothing;
 *  - `pending`: the page's eyebrow and a "Loading…" heading, the page's one
 *    top heading until the subject's own stands (`QueryParamPage`).
 */
export function PageUnread({ status, what, testId, eyebrow, headingClassName = "text-3xl font-bold text-ink-primary" }: {
    status: UnreadState["status"];
    /** What the page would have shown, as `NetworkReadFailedNotice` takes it. */
    what: string;
    /** The failed notice's test id. */
    testId: string;
    eyebrow: string;
    headingClassName?: string;
}) {
    if (status === "absent") return null;
    return (
        <div className={PAGE_UNREAD_FRAME}>
            {status === "failed" ? (
                <NetworkReadFailedNotice what={what} testId={testId} />
            ) : (
                <>
                    <PageEyebrow>{eyebrow}</PageEyebrow>
                    <h1 className={headingClassName}>Loading…</h1>
                </>
            )}
        </div>
    );
}
