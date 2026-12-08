/**
 * publicClient.ts — the page's standalone viem public client, and the RPC it reads.
 *
 * Reading needs an RPC, never a wallet: this module imports no wallet code
 * (no `wagmi`, no connector, no signer), so a marketing page reads the chain
 * through it without loading the wallet stack (docs/FRONTEND.md
 * § "Wallet-provider scope per route"). wagmi's config, which the app pages
 * mount, is built in `lib/shared/wagmi.ts` on the same `pageRpcUrl`.
 *
 * The one development shim that serves a read, the debug client
 * (`lib/shared/debugClient.ts`), attaches here, on every page that reads.
 */
import { createPublicClient } from "viem";
import { DEVNET_CHAIN_ID, activeChain, localAnvil } from "./chains";
import { mockAwareHttp } from "./mockTransport";
import { readUserEndpoints, sanitizeEndpointUrl } from "./userEndpoints";
import { attachDebugClient } from "./debugClient";

// The RPC transport points straight at the chain endpoint in every
// environment — the static export has no server to proxy through, and the
// browser reaches a CORS-permissive local Anvil / a public endpoint directly.
// The visitor's own endpoint for the page's chain wins; else the site's own,
// a free public endpoint the build names for that chain, a courtesy for a
// first look. No deployment record names an endpoint for the site. With
// neither, the page's reads are refused (`mockAwareHttp`): no request goes to
// the endpoint a software library lists for the chain.
// The endpoint is read once at module load, so a change applies on the next
// reload.

/**
 * The site's own endpoint for `chainId`: the build's entry for that chain in
 * `NEXT_PUBLIC_RPC_URL_BY_CHAIN`, a JSON object from a chain's number to an
 * http(s) address (`{"11155111":"https://…"}`); else, for the local chain,
 * the project's own definition of it (`localAnvil`). Undefined when the build
 * names none. `next.config.mjs` refuses a build whose map is malformed or
 * holds a private endpoint of its environment.
 */
export function siteRpcUrlFor(
    chainId: number,
    byChain: string | undefined = process.env.NEXT_PUBLIC_RPC_URL_BY_CHAIN,
): string | undefined {
    let named: string | undefined;
    try {
        const map: unknown = JSON.parse(byChain || "{}");
        if (typeof map === "object" && map !== null && !Array.isArray(map)) {
            named = sanitizeEndpointUrl((map as Record<string, unknown>)[String(chainId)]);
        }
    } catch {
        named = undefined;
    }
    if (named) return named;
    return chainId === DEVNET_CHAIN_ID ? localAnvil.rpcUrls.default.http[0] : undefined;
}

/** The visitor's own endpoint for the page's chain, if one is set. */
export const userRpcOverride = readUserEndpoints().rpcUrl;

/** The site's own endpoint for the page's chain, if the build names one. */
export const siteRpcUrl = siteRpcUrlFor(activeChain.id);

/** The RPC this page reads: the visitor's own for the page's chain, else the
 *  site's. Undefined when neither is named; every read is then refused. */
export const pageRpcUrl = userRpcOverride ?? siteRpcUrl;

export const publicClient = createPublicClient({
    chain: activeChain,
    transport: mockAwareHttp(pageRpcUrl),
});

// Browser-only, development builds only: window.figaroPublicClient and the
// RPC trace log. A no-op outside the browser and in a production build.
attachDebugClient(pageRpcUrl);
