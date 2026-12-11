"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { usePublicClient } from "wagmi";
import Link from "@/components/shared/Link";
import { isE2EMockSession } from "@/lib/shared/e2e";
import { useMounted } from "@/lib/shared/useMounted";
import { pageRpcUrl } from "@/lib/shared/publicClient";
import { OWN_ENDPOINTS_HREF, isOwnEndpointsPath } from "@/lib/shared/userEndpoints";
import type { HistoryDisagreement } from "@/lib/core/eventCache";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";
import { useSecondHistoryReading } from "@/lib/core/useSecondHistoryReading";
import { disagreedEventsLabel } from "@/lib/shared/historyDisagreementText";

/**
 * The banner on the pages that load a wallet, about the endpoint the page
 * reads the chain through. Three messages, chosen from the settings and never
 * from the test read, since a read that fails cannot tell "none named" from
 * "named and not answering":
 *
 *  - No endpoint: the site names none for the page's chain and the visitor has
 *    entered none (`pageRpcUrl` is undefined). It says so and links to
 *    `/endpoints`, with a wallet connected or not: a wallet answers only the
 *    reads that go through it, and the scans of the registries, the list of
 *    members and the data explorer read through the page's endpoint. Not shown
 *    on the endpoints form itself, where it would link to the page it is on.
 *  - Unreachable: an endpoint is named and the test read fails.
 *  - Disagreement: the connected wallet's own service, the event cache's
 *    second reading (`useSecondHistoryReading`), returns other events than
 *    the page's endpoint for the same blocks. It names each contract event
 *    the two disagree on, says that the page cannot tell which is complete,
 *    that a view that only displays those events does not display them, and
 *    that what a party needs in order to act is shown as the page's endpoint
 *    returned it; it names neither service as right, and names the way out
 *    for each case. It claims nothing about point reads, which are never
 *    compared. Not shown on `/evidence-display`, which reads the endpoint its
 *    link names and is never compared. With no wallet connected, or with an
 *    endpoint of the visitor's own, there is no second reading, and it never
 *    shows.
 *
 * A mock session (`?e2e=mock`) answers every read itself, so none shows.
 */
export function RpcBanner() {
    useSecondHistoryReading();
    const disagreements = useHistoryDisagreements();
    const mounted = useMounted();
    const pathname = usePathname() ?? "";
    const isE2EMock = isE2EMockSession();
    if (!mounted || isE2EMock) return null;
    if (!pageRpcUrl) return isOwnEndpointsPath(pathname) ? null : <NoEndpointBanner />;
    if (disagreements.length > 0 && !isUncomparedPath(pathname)) return <DisagreementBanner disagreements={disagreements} />;
    return <UnreachableBanner />;
}

/** The route whose reads go to the endpoint its link names, outside the event
 *  cache, so no second reading compares them (`buildProcessTimeline`'s
 *  `outside`). */
const isUncomparedPath = (pathname: string): boolean => pathname.replace(/\/+$/, "") === "/evidence-display";

// Opaque `bg-canvas` rather than a `bg-warning/N` tint: the banner is
// `fixed`, so a translucent fill would composite over whatever scrolls
// beneath it. The status is carried by the ocher rule and the `-fg` text
// channel, both measured against canvas (lib/shared/designTokenValues.ts).
const BANNER_CLASS = "fixed left-0 right-0 top-16 z-50 bg-canvas border-y border-warning text-warning-fg text-sm py-2 text-center";

function NoEndpointBanner() {
    return (
        <div className={BANNER_CLASS} data-testid="rpc-banner-no-endpoint">
            This site names no endpoint for this chain, and this browser has none of its own, so nothing is read
            from the chain.{" "}
            <Link href={OWN_ENDPOINTS_HREF} className="underline">
                Enter your own endpoint
            </Link>
            .
        </div>
    );
}

function DisagreementBanner({ disagreements }: { disagreements: readonly HistoryDisagreement[] }) {
    const named = disagreedEventsLabel(disagreements);
    return (
        <div className={BANNER_CLASS} data-testid="rpc-banner-disagreement">
            Your wallet&apos;s service and this page&apos;s endpoint return different events from this chain&apos;s
            history: {named}. This page cannot tell which of the two is complete. A view that only displays these
            events does not display them. What you need in order to act on a process or an order is still shown as
            this page&apos;s endpoint returned it. If this page&apos;s endpoint is the one that falls short,{" "}
            <Link href={OWN_ENDPOINTS_HREF} className="underline">
                enter your own endpoint
            </Link>
            . If your wallet&apos;s service is the one that falls short, change your wallet&apos;s network endpoint or
            disconnect your wallet. Events in blocks newer than the last block both call final are not compared.
        </div>
    );
}

function UnreachableBanner() {
    const publicClient = usePublicClient();
    const [available, setAvailable] = useState<boolean | null>(null);

    useEffect(() => {
        let mounted = true;

        // Perform a short series of attempts before declaring the RPC unreachable.
        // If any attempt succeeds we mark available and continue background polling.
        const initialAttempts = async () => {
            if (!publicClient) {
                if (mounted) setAvailable(false);
                return;
            }

            const timeout = (ms: number) => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));

            const tryOnce = async (ms: number) => {
                const race = Promise.race([timeout(ms)]);
                // Try wagmi publicClient first, then fall back to the window helper if present.
                const tryClient = async () => {
                    try {
                        if (publicClient?.getBlockNumber) return await publicClient.getBlockNumber();
                    } catch (e) {
                        // swallow and try fallback
                    }
                    try {
                        const figaroWin = window as typeof window & { figaroPublicClient?: { getBlockNumber: () => Promise<bigint> } };
                        const wp = figaroWin.figaroPublicClient;
                        if (wp?.getBlockNumber) return await wp.getBlockNumber();
                    } catch (e) {
                        // swallow
                    }
                    throw new Error('no-client');
                };

                return Promise.race([tryClient(), race]);
            };

            // Try a few times with modest backoff before showing the banner.
            const attempts = [1500, 2500, 4000];
            for (let t of attempts) {
                try {
                    await tryOnce(t);
                    if (mounted) setAvailable(true);
                    return;
                } catch (e) {
                    // continue to next attempt
                }
            }

            // After initial attempts failed, mark unavailable but continue polling
            if (mounted) setAvailable(false);
        };

        // Background poll: keep trying to discover the RPC. If found, flip to available.
        const poll = async () => {
            if (!publicClient) return;
            try {
                await publicClient.getBlockNumber();
                if (mounted) setAvailable(true);
            } catch (e) {
                // ignore and allow next poll
            }
        };

        initialAttempts();
        const id = setInterval(poll, 5000);
        return () => {
            mounted = false;
            clearInterval(id);
        };
    }, [publicClient]);

    if (available === null || available === true) return null;

    return (
        <div className={BANNER_CLASS} data-testid="rpc-banner-unreachable">
            RPC unreachable — on-chain queries are disabled until your node is available.
        </div>
    );
}
