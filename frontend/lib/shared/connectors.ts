import { unstable_connector, type Connector } from "wagmi";
import type { HttpTransportConfig, Transport } from "viem";
// Scoped subpath, NOT the "wagmi/connectors" barrel: that barrel re-exports
// every connector type (`porto`, `tempoWallet`, `walletConnect`, ...), each
// of which statically imports its own peer package. We install none of
// those peers, so webpack's module-graph resolution fails
// hard on the barrel even though only `injected` is used.
// `wagmi/connectors/injected` is isolated (re-exports `injected` from
// `@wagmi/core` only).
import { injected } from "wagmi/connectors/injected";
import { mockAwareHttpInOrder } from "./mockTransport";
import { isE2EMockSession, isE2EDevnetSession } from "./e2e";

/**
 * The connector this config registers: wagmi's bare `injected()`, which
 * reaches the provider at `window.ethereum`.
 *
 * Every other wallet comes from the browser at runtime. With
 * `multiInjectedProviderDiscovery` (`wagmi.ts`), each wallet that announces
 * itself by EIP-6963 becomes a connector of its own, under the name and icon
 * it announced. The bare connector stays for a provider that sets
 * `window.ethereum` and announces nothing, as the development and test
 * shims do (`devShims.ts`). A wallet on another device connects by QR
 * code only while the visitor has entered a WalletConnect project id of its
 * own on `/endpoints`: that connector is built at runtime and loaded by
 * dynamic import (`qrWalletConnector.ts`), never registered here, and the
 * build carries no project id.
 */
export const connectors = [injected()];

/** wagmi's id for the bare `injected()` connector, the one with no target. */
const BARE_INJECTED_ID = "injected";

/**
 * Pick an injected-type connector out of a live connector list: the first
 * one, which is the bare `window.ethereum` connector this config registers.
 * Only ClientInit's devnet auto-connect uses it, where the test shim sets
 * `window.ethereum` and announces nothing. A visitor's connect affordance
 * chooses among `offeredWallets` instead.
 */
export function findInjectedConnector(
    connectorList: readonly Connector[],
): Connector | undefined {
    return connectorList.find((connector) => connector.type === "injected");
}

/**
 * The wallets a visitor can choose among, from a live connector list.
 *
 * Every wallet the browser announced by EIP-6963 is offered, in the order
 * wagmi holds them. The bare `window.ethereum` connector is offered only when
 * a provider stands there and no announced wallet is that same provider, so
 * one wallet is never listed twice. With no provider at all, the list is
 * empty. The providers are read through each connector's own `getProvider`;
 * one that throws counts as no provider.
 */
export async function offeredWallets(
    connectorList: readonly Connector[],
): Promise<Connector[]> {
    const withProvider = await Promise.all(
        connectorList.map(async (connector) => ({
            connector,
            provider: await connector.getProvider().catch(() => undefined),
        })),
    );
    const present = withProvider.filter(({ provider }) => provider !== undefined && provider !== null);
    const announced = present.filter(({ connector }) => connector.id !== BARE_INJECTED_ID);
    const bare = present.filter(
        ({ connector, provider }) =>
            connector.id === BARE_INJECTED_ID
            && !announced.some((entry) => entry.provider === provider),
    );
    return [...bare, ...announced]
        .map(({ connector }) => connector);
}

/**
 * Transport that routes a CONNECTED wallet's reads through its own EIP-1193
 * provider, falling back to `mockAwareHttp` — so a participant's reads ride
 * the infrastructure their wallet already pays for (MetaMask's RPC, etc.),
 * never the operator's default endpoint.
 *
 * Per-request policy, decided at this one chokepoint (same discipline as
 * `mockAwareHttp`'s mock short-circuit):
 *  - e2e sessions (`?e2e=mock` / `?e2e=devnet`) go straight to the http leg —
 *    byte-identical to today; the dev/test `window.ethereum` shims serve only
 *    account/sign methods and must never be asked to read.
 *  - Otherwise the wallet leg is tried first. wagmi's `unstable_connector`
 *    guards the two hazards itself: no connected injected connector →
 *    ProviderDisconnectedError; wallet on a different chain than the request →
 *    ChainDisconnectedError (verified against @wagmi/core: it checks
 *    `eth_chainId` before forwarding). ANY wallet-leg failure falls through to
 *    http — the http leg is the arbiter, so a revert re-raised there still
 *    propagates with its payload (mockAwareHttp's rule), and a wallet that
 *    doesn't serve a method (e.g. eth_sendRawTransaction on MetaMask) costs
 *    one rejected attempt, never a broken call.
 *
 * The injected connector type covers bare `injected()` and every wallet
 * the browser announced by EIP-6963, the only connector kind this app has;
 * any other connector type would simply fall through to http.
 *
 * With no `url` the http leg refuses every request (`mockAwareHttp`): a
 * connected wallet still serves what goes through it, and nothing else is read.
 *
 * `walletTransport` is injectable for tests only — the default is the real
 * wagmi connector transport.
 */
export function connectorFirstTransport(
    url: string | readonly string[] | undefined,
    config?: HttpTransportConfig,
    walletTransport: Transport = unstable_connector(injected, { retryCount: 0 }),
): Transport {
    // The page's endpoints, tried in order after the wallet (`mockAwareHttpInOrder`).
    const viaHttp = mockAwareHttpInOrder(typeof url === "string" ? [url] : (url ?? []), config);
    return (opts) => {
        const walletInstance = walletTransport(opts);
        const httpInstance = viaHttp(opts);
        return {
            ...httpInstance,
            // The wallet's provider answers first, so no one endpoint serves
            // the reads: the key says so, and the event cache keeps nothing
            // for a client of this transport (`scanService`).
            config: { ...httpInstance.config, key: "connector-first" },
            request: async (args) => {
                if (isE2EMockSession() || isE2EDevnetSession()) {
                    return httpInstance.request(args);
                }
                try {
                    return await walletInstance.request(args);
                } catch {
                    return httpInstance.request(args);
                }
            },
        };
    };
}
