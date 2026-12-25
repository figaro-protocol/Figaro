"use client";

import { Footer } from "@/components/shared/Footer";

/**
 * The footer of the pages that load a wallet: the `(app)` and `(tools)`
 * layouts mount this (through `WalletTierShell`), never `Footer` itself.
 *
 * Next lists, for each page, the chunks of every client component its server
 * components import (`page_client-reference-manifest.js`). It keys a client
 * component by its file and joins the lists of every layout at the page's path
 * and above with the route groups removed, the last layout winning
 * (`entryNameToGroupName` and `mergeManifest` in next's
 * `flight-manifest-plugin`). A client component that a server component of
 * `(marketing)` and one of `(app)` or `(tools)` both import directly is then
 * listed, on a marketing page, with the chunks of the wallet layout, and the
 * marketing page's HTML requests wagmi and the connectors. Behind this client
 * wrapper `Footer` is imported directly by the marketing layout alone.
 * `scripts/check-marketing-bundle-no-wallet.mjs` holds the rule on the build.
 */
export function WalletTierFooter() {
    return <Footer ownEndpoints />;
}
