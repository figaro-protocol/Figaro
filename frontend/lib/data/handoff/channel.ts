/**
 * Handoff-channel factory — which transport a wallet's `HandoffChannel`
 * (the wire protocol in `@figaro-protocol/sdk/handoff`) runs over, for one
 * counterparty.
 *
 * The set of transports is open. A transport is registered under a role name
 * (`registerHandoffTransport`) with two functions: `serves` says whether it
 * can carry messages between this wallet and this counterparty, and `open`
 * opens the wallet's channel on it. The factory asks the registered
 * transports in the order they were registered, and the first that serves the
 * pair carries it. Nothing here branches on a transport's name. A transport
 * carries only the opaque messages the ceremonies and `sealedOrders.ts` hand
 * it: an order is sealed before any transport holds it, and a ceremony's
 * payload is wrapped to the counterparty's key.
 *
 * When no registered transport serves the pair, the answer is the links-only
 * floor (`createNullChannel`): no push transport, and every send refuses.
 *
 * This site registers two transports, each answering from facts it reads:
 *   - `e2e-message-bus`: the in-memory bus of the e2e harness. It serves in an
 *     e2e mock session, and in an e2e devnet session unless the build runs
 *     those sessions over the wallet inbox.
 *   - `wallet-inbox`: an XMTP direct message (`xmtpChannel.ts`). It serves when
 *     the wallet can sign, the wallet already has an XMTP inbox, and the
 *     counterparty has one too (`walletHasXmtpInbox`, a signature-free probe).
 *     No setting picks it: a wallet with an inbox chose it somewhere.
 *
 * One test setting bears on the choice: an e2e build that carries
 * `NEXT_PUBLIC_E2E_HANDOFF_CHANNEL=xmtp` runs its devnet sessions over the
 * wallet inbox against the broker `NEXT_PUBLIC_XMTP_ENV` names (a local one
 * in CI), and there the inbox serves without the probe. `next.config.mjs`
 * refuses the setting in a deploy build.
 */

import type { FigaroHandoffChannel as HandoffChannel } from "./sealedOrders";
import { isE2EMockSession, isE2EDevnetSession } from "@/lib/shared/e2e";

/** The pair a transport is asked to serve. */
export interface HandoffTransportPair {
    /** The connected wallet, lowercased. */
    address: string;
    /** The other party, lowercased; absent for a wallet's own inbox, which
     *  listens for every counterparty. */
    counterparty?: string;
    /** The wallet's message signer, once wagmi hands it over. */
    signMessage?: (message: string) => Promise<`0x${string}`>;
}

/** One transport, registered under a role name. */
export interface HandoffTransport {
    /** Whether this transport can carry messages between the pair. A probe
     *  that fails answers false: the floor always works. */
    serves(pair: HandoffTransportPair): boolean | Promise<boolean>;
    /** Open the wallet's channel on this transport. The factory opens one
     *  channel per transport and wallet, and every counterparty it serves
     *  shares it. */
    open(pair: HandoffTransportPair): Promise<HandoffChannel>;
}

/** The e2e build's devnet sessions cross the wallet inbox, not the mock bus.
 *  Read as a literal so the build inlines it. */
const E2E_OVER_XMTP = process.env.NEXT_PUBLIC_E2E_HANDOFF_CHANNEL === "xmtp";

const TRANSPORTS = new Map<string, HandoffTransport>([
    ["e2e-message-bus", {
        // Uses the shared, sessionStorage-backed detector so the mode survives
        // param-dropping <Link> navigations (e.g. browse → /checkout).
        serves: () => isE2EMockSession() || (isE2EDevnetSession() && !E2E_OVER_XMTP),
        open: async ({ address }) => {
            const { createMockChannel } = await import("./mockChannel");
            return createMockChannel(address);
        },
    }],
    ["wallet-inbox", {
        // The channel can only be created with the wallet's signer. An e2e
        // run starts on an empty broker, where the probe answers no for every
        // wallet: there the channel registers the inbox itself.
        serves: async ({ address, counterparty, signMessage }) => {
            if (!signMessage) return false;
            if (E2E_OVER_XMTP && isE2EDevnetSession()) return true;
            // The xmtpChannel import is lazy — webpack emits it as its own
            // chunk; the module itself lazy-imports @xmtp/browser-sdk, keeping
            // WASM out of the server bundle.
            const { walletHasXmtpInbox } = await import("@/lib/data/handoff/xmtpChannel");
            const reached = await Promise.all([address, ...(counterparty ? [counterparty] : [])].map(walletHasXmtpInbox));
            return reached.every(Boolean);
        },
        open: async ({ address, signMessage }) => {
            if (!signMessage) throw new Error("The wallet inbox opens only with the wallet's signer.");
            const { createXmtpChannel } = await import("@/lib/data/handoff/xmtpChannel");
            return createXmtpChannel(address, signMessage);
        },
    }],
]);

/** Register a transport under its role name. Last write wins, and a new role
 *  is asked after every role registered before it: a transport another
 *  builder brings lands here without touching the code that chooses.
 *  @public — the consumer is a builder's own transport, registered beside
 *  this site's two; no page of this site registers one. */
export function registerHandoffTransport(role: string, transport: HandoffTransport): void {
    TRANSPORTS.set(role, transport);
}

/** Opened channels keyed by transport role and wallet. */
const openedChannels = new Map<string, HandoffChannel>();

/** The channel each pair was given, keyed by wallet and counterparty. A pair
 *  asked without a signer is not kept: wagmi hands the wallet client over
 *  after the first render, and a kept floor would answer the caller that
 *  comes back WITH the signer. */
const chosenChannels = new Map<string, HandoffChannel>();

/** In-flight creations keyed the same way as the two caches — the
 *  single-flight gate. Multiple subscribers (the header badge + both /orders
 *  subscriptions) can request the channel on the SAME render pass; without
 *  this, each await gap before the cache is written admits another creation.
 *  For XMTP that is not just waste: two concurrent `Client.create` calls fight
 *  over the same exclusive OPFS sync access handle ("Access Handles cannot be
 *  created…", as the relay smoke shows) and can mint spurious installations.
 *  A failed flight is removed so the next caller (e.g. one that now HAS the
 *  wallet signer) retries cleanly. */
const pending = new Map<string, Promise<HandoffChannel>>();

/** Join the in-flight creation for `key`, or start one. A resolved channel
 *  lands in `cache` when `keep` says so; rejection propagates to every joiner
 *  and clears the flight. */
function sharedCreate(
    key: string,
    cache: Map<string, HandoffChannel>,
    create: () => Promise<HandoffChannel>,
    keep = true,
): Promise<HandoffChannel> {
    const cached = cache.get(key);
    if (cached) return Promise.resolve(cached);
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    const creating = create().then((ch) => {
        if (keep) cache.set(key, ch);
        return ch;
    });
    pending.set(key, creating);
    void creating.catch(() => {}).finally(() => pending.delete(key));
    return creating;
}

/** The first registered transport that serves the pair, or null. */
async function servingTransport(pair: HandoffTransportPair): Promise<[string, HandoffTransport] | null> {
    for (const entry of TRANSPORTS) {
        if (await entry[1].serves(pair)) return entry;
    }
    return null;
}

/**
 * Get or create the HandoffChannel that carries messages between `address`
 * and `counterparty`: the channel of the first registered transport that
 * serves the pair, or the links-only floor when none does.
 *
 * @param address  Wallet address (checksummed or lowercase).
 * @param signMessage  Wallet signing capability, which a transport may need.
 * @param counterparty  The other party; omitted for the wallet's own inbox.
 */
export async function getHandoffChannel(
    address: string,
    signMessage?: (message: string) => Promise<`0x${string}`>,
    counterparty?: string,
): Promise<HandoffChannel> {
    const pair: HandoffTransportPair = {
        address: address.toLowerCase(),
        ...(counterparty ? { counterparty: counterparty.toLowerCase() } : {}),
        ...(signMessage ? { signMessage } : {}),
    };
    // ONE flight covers the choice and the creation: a probe is an async
    // gap, and a probe outside the gate would let two concurrent callers each
    // start a creation (the single-flight suite pins this).
    return sharedCreate(`pair|${pair.address}|${pair.counterparty ?? ""}`, chosenChannels, async () => {
        const serving = await servingTransport(pair);
        if (!serving) {
            const { createNullChannel } = await import("./nullChannel");
            return createNullChannel();
        }
        const [role, transport] = serving;
        return sharedCreate(`open|${role}|${pair.address}`, openedChannels, () => transport.open(pair));
    }, !!signMessage);
}
