/**
 * The one line a page shows in the place of a read that failed
 * (`NetworkRead` status `failed`, `lib/shared/networkRead.ts`), where the
 * failure would otherwise read as emptiness or leave the page blank.
 *
 * It says that the network could not be read, and nothing else: no stand-in
 * entry, no default value, no empty-state sentence (which would claim the
 * network answered with nothing), and no action (docs/OPEN_WORLD.md § 1 "No
 * fallbacks"). A read that answered empty is not a failure and never shows
 * it. The ocher text channel is the one `RpcBanner` uses for the endpoint.
 */
export interface NetworkReadFailedNoticeProps {
    /** What the place would have shown, as a noun phrase: "the registered members". */
    what: string;
    /** The line's test id. */
    testId: string;
}

export function NetworkReadFailedNotice({ what, testId }: NetworkReadFailedNoticeProps) {
    return (
        <p role="status" className="text-sm text-warning-fg" data-testid={testId}>
            The network could not be read for {what}, so nothing is shown here.
        </p>
    );
}
