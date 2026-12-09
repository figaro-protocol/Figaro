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
import { mockAwareHttp, mockAwareHttpInOrder } from "./mockTransport";
import { readUserEndpoints, sanitizeEndpointUrl } from "./userEndpoints";
import { attachDebugClient } from "./debugClient";

// The RPC transport points straight at the chain endpoint in every
// environment — the static export has no server to proxy through, and the
// browser reaches a CORS-permissive local Anvil / a public endpoint directly.
// The visitor's own endpoint for the page's chain wins; else the site's own,
// a free public endpoint the build names for that chain, or a list of them
// tried in order, a courtesy for a first look. No deployment record names an
// endpoint for the site, and no list is bundled: the build names it. With
// neither, the page's reads are refused (`mockAwareHttp`): no request goes to
// the endpoint a software library lists for the chain.
// The endpoint is read once at module load, so a change applies on the next
// reload.

/**
 * The site's own endpoints for `chainId`, in the order they are tried: the
 * build's entry for that chain in `NEXT_PUBLIC_RPC_URL_BY_CHAIN`, a JSON object
 * from a chain's number to an http(s) address or to a list of them
 * (`{"11155111":"https://…"}`, `{"11155111":["https://…","https://…"]}`);
 * else, for the local chain, the project's own definition of it
 * (`localAnvil`). Empty when the build names none. An element that is not an
 * http(s) address is left out. `next.config.mjs` refuses a build whose map is
 * malformed or holds a private endpoint of its environment.
 */
export function siteRpcUrlsFor(
    chainId: number,
    byChain: string | undefined = process.env.NEXT_PUBLIC_RPC_URL_BY_CHAIN,
): string[] {
    let named: string[] = [];
    try {
        const map: unknown = JSON.parse(byChain || "{}");
        if (typeof map === "object" && map !== null && !Array.isArray(map)) {
            const entry = (map as Record<string, unknown>)[String(chainId)];
            named = (Array.isArray(entry) ? entry : [entry])
                .map((url) => sanitizeEndpointUrl(url))
                .filter((url): url is string => !!url);
        }
    } catch {
        named = [];
    }
    if (named.length > 0) return named;
    return chainId === DEVNET_CHAIN_ID ? [localAnvil.rpcUrls.default.http[0]] : [];
}

/** The visitor's own endpoint for the page's chain, if one is set. */
export const userRpcOverride = readUserEndpoints().rpcUrl;

/** The endpoints this page reads, in the order they are tried: the visitor's
 *  own for the page's chain, alone and never mixed with the site's; else the
 *  site's list. Empty when neither is named; every read is then refused. */
export const pageRpcUrls: readonly string[] = userRpcOverride ? [userRpcOverride] : siteRpcUrlsFor(activeChain.id);

/** The first endpoint this page reads (`pageRpcUrls`): the visitor's own for
 *  the page's chain, else the site's first. Undefined when neither is named. */
export const pageRpcUrl = pageRpcUrls[0];

/** One standalone client for each of the page's endpoints, in order: a scan
 *  reads through one of them from its start to its end, so the history it
 *  keeps is one endpoint's (`lib/core/eventCache.ts`). */
const endpointClient = (url: string | undefined) =>
    createPublicClient({ chain: activeChain, transport: mockAwareHttp(url) });
const endpointClients = pageRpcUrls.map(endpointClient);

/** The page's client. Point reads (a contract call, a block number) try the
 *  page's endpoints in order (`mockAwareHttpInOrder`). With several, it
 *  carries `scanServices`, the client of each endpoint, for the event cache's
 *  scans; with one, it is that endpoint's own client. */
export const publicClient: ReturnType<typeof endpointClient> = endpointClients.length > 1
    ? (createPublicClient({ chain: activeChain, transport: mockAwareHttpInOrder(pageRpcUrls) })
        .extend(() => ({ scanServices: endpointClients })) as unknown as ReturnType<typeof endpointClient>)
    : (endpointClients[0] ?? endpointClient(undefined));

// Browser-only, development builds only: window.figaroPublicClient and the
// RPC trace log. A no-op outside the browser and in a production build.
attachDebugClient(pageRpcUrl);
