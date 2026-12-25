"use client";

/**
 * EndpointCrossCheckLine — the explorer's line on whether a second endpoint
 * returns the same order emitters' logs as the endpoint the page read, over
 * the same blocks (`useSecondEndpointCheck`). An endpoint can answer short
 * and look complete; only a second one shows it. The line names neither
 * endpoint as right: where they differ, the page cannot tell which is
 * complete, and the figures stay the page endpoint's.
 */
import Link from "@/components/shared/Link";
import type { ReadScope } from "@figaro-protocol/sdk/derive";
import { OWN_ENDPOINTS_HREF } from "@/lib/shared/userEndpoints";
import { plural } from "@/lib/shared/utils";
import { useSecondEndpointCheck, type SecondEndpointCheck } from "@/lib/data/useSecondEndpointCheck";

/** The line for one state of the comparison, over `scope`. */
function EndpointCrossCheckText({ check, scope }: { check: SecondEndpointCheck; scope: ReadScope | null }) {
    const blocks = scope ? `blocks ${scope.fromBlock} to ${scope.toBlock}` : "";
    switch (check.state) {
        case "unnamed":
            return (
                <>
                    No second endpoint is named in this browser for this chain, so these logs are compared with no
                    other endpoint. You can name one on{" "}
                    <Link href={OWN_ENDPOINTS_HREF} className="underline hover:text-ink-heading">{OWN_ENDPOINTS_HREF}</Link>.
                </>
            );
        case "no-range":
            return <>The block range this page read is not known, so no second endpoint is asked for it.</>;
        case "moved":
            return <>This page now reads through another endpoint than the one these figures were read through, so {check.host} is not asked until the page reads again.</>;
        case "pending":
            return <>Asking {check.host} for the order events in {blocks}&hellip;</>;
        case "other-chain":
            return <>{check.host} serves chain {check.chainId}, not chain {scope?.chainId}, so its logs are not compared.</>;
        case "compared": {
            const c = check.check;
            if ("failure" in c) return <>No comparison: {c.failure}</>;
            if (c.verdict === "agree") {
                return <>{check.host} returned the same logs of the order emitters in {blocks} as {scope?.endpoint}.</>;
            }
            if (c.verdict === "diverge") {
                const disputed = c.reports.reduce((n, r) => n + r.report.disputedKeys.length, 0);
                return (
                    <>
                        {check.host} and {scope?.endpoint} returned different logs of the order emitters in {blocks}:{" "}
                        {plural(disputed, "log", "logs")} one of them lacks. This page cannot tell which is
                        complete; the figures on it are {scope?.endpoint}&apos;s.
                    </>
                );
            }
            return <>The logs were not compared.</>;
        }
    }
}

/** The line under the explorer's corpus line. */
export function EndpointCrossCheckLine({ scope }: { scope: ReadScope | null }) {
    const check = useSecondEndpointCheck(scope);
    const verdict = check.state === "compared" && "verdict" in check.check ? check.check.verdict : check.state;
    return (
        <p className="text-xs text-ink-muted leading-relaxed" data-testid="endpoint-cross-check" data-verdict={verdict}>
            <EndpointCrossCheckText check={check} scope={scope} />
        </p>
    );
}
