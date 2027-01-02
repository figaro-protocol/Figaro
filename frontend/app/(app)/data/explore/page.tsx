import type { Metadata } from "next";
import { Suspense } from "react";
import { PAGE_FRAME } from "@/components/shared/pageFrame";
import Link from "@/components/shared/Link";
import { withOg } from "@/lib/shared/pageMetadata";
import { DataExplorer } from "@/components/data/DataExplorer";

/**
 * /data/explore — the graph-query surface `docs/DATA_LAYER.md`
 * promises ("agents discover work through graph queries, not platform-mediated
 * matching"), for the human who wants to ask the questions themselves.
 *
 * `(app)` tier, but SPECTATOR-CAPABLE like `/audit`: every view reads the
 * public events through the standalone client and nothing here is gated on a
 * connected wallet. Server component — the `<DataExplorer />` child carries
 * its own `"use client"` and reads its view + wallet subject from the query
 * string behind a Suspense boundary (open-world ids ride in query params,
 * never route segments).
 *
 * The nav label derives from this title.
 */
export const metadata: Metadata = withOg({
    title: "Data explorer — Figaro",
    description:
        "Query the public graphs the protocol emits — markets drawn by process design, by token or by both, one overlay per attestable clause family in use, value flow per denomination, and any wallet's public trading history. Each layer carries its own truth boundary; projected in your browser from the network's own events.",
});

export default function DataExplorePage() {
    return (
        <div className={PAGE_FRAME} data-testid="data-explore-page">
            <header className="space-y-2">
                <h1 className="text-heading-h2 text-ink-heading">Data explorer</h1>
                <p className="text-sm text-ink-body max-w-2xl">
                    The graphs a Figaro network emits, each rendered as its own layer with the
                    guarantee behind it named &mdash; what the Core enforces, what an institution
                    declared, what is anchored on chain with its content off it, and what is read
                    from a composed venue. No wallet, no account: everything here is public by
                    construction.
                </p>
                <p className="text-sm text-ink-body max-w-2xl">
                    Every graph here is read from the events of contracts at fixed addresses.{" "}
                    <Link href="/contracts" className="underline hover:text-ink-heading">
                        Compare the code at those addresses
                    </Link>{" "}
                    with the code the repository&rsquo;s release builds.
                </p>
            </header>

            <Suspense fallback={<p className="text-sm text-ink-muted">Reading the chain&hellip;</p>}>
                <DataExplorer />
            </Suspense>
        </div>
    );
}
