/**
 * The one stand-in for `wagmi` the unit tests share: the connected wallet,
 * the chain id, the public client and (none) the wallet client, each answered
 * as wagmi answers them.
 *
 * Vitest hoists `vi.mock` above the imports, so a test reaches this module
 * from an async factory:
 *
 *     vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({
 *         address: () => WALLET,
 *         client: () => CLIENT,
 *     }));
 *
 * Each option is read on every call, so a test that changes the wallet or the
 * client between renders (a hoisted `m.address`) is answered with the change.
 * The browser holds no wallet: `useConnectors` answers one empty list, the
 * same list on every call as wagmi keeps it, and `useConnect` connects
 * nothing. `extra` adds the other hooks a test stands in for
 * (`useWriteContract`, `useReadContract`, …), and replaces any of these on a
 * name clash.
 */
import { CHAIN_ID } from "./parties";
import { chainTimeClient } from "./chainTimeMock";

const NO_CONNECTORS: readonly unknown[] = [];

export interface WagmiMockOptions {
    /** The connected wallet; `undefined` (the default) when none is. */
    address?: () => string | undefined;
    /** The public client; `{ chain: { id: chainId } }` when not given. */
    client?: () => unknown;
    /** The chain id `useChainId` and `useConnection` answer (default 31337). */
    chainId?: number;
}

export function wagmiMock(options: WagmiMockOptions = {}, extra: Record<string, unknown> = {}) {
    const chainId = options.chainId ?? CHAIN_ID;
    return {
        useAccount: () => {
            const address = options.address?.();
            return { address, isConnected: address !== undefined, status: address !== undefined ? "connected" : "disconnected" };
        },
        useChainId: () => chainId,
        useConnection: () => ({ chainId }),
        usePublicClient: () => (options.client ? options.client() : { chain: { id: chainId } }),
        useConnectors: () => NO_CONNECTORS,
        useConnect: () => ({ connect: () => undefined }),
        // No wallet client unless a test stands one in (`extra`): what wagmi
        // answers before the wallet's client is ready.
        useWalletClient: () => ({ data: undefined }),
        ...extra,
    };
}

/** The one signature the signing wallet below gives to every prompt. */
export const WALLET_SIGNATURE = `0x${"11".repeat(65)}` as const;

/**
 * `wagmiMock` for a wallet that signs: every typed-data prompt is answered
 * with `WALLET_SIGNATURE`, after `onPrompt` has seen it (a test records the
 * prompt there, or throws as a wallet that refuses does). No wallet client,
 * unless `extra` stands one in. The order flow reads the chain's time from
 * the public client before it asks for a signature (`assertDeadlineStands`),
 * so the client a test does not give answers the latest block too, at a time
 * before the deadline of every order the tests build (`chainTimeClient`); a
 * test that gives its own client gives it that read.
 */
export function signingWagmiMock<P = unknown>(options: WagmiMockOptions, onPrompt?: (typedData: P) => void, extra: Record<string, unknown> = {}) {
    const timed = { chain: { id: options.chainId ?? CHAIN_ID }, ...chainTimeClient() };
    return wagmiMock({ ...options, client: options.client ?? (() => timed) }, {
        useWalletClient: () => ({ data: null }),
        useSignTypedData: () => ({
            signTypedDataAsync: async (typedData: P) => {
                onPrompt?.(typedData);
                return WALLET_SIGNATURE;
            },
        }),
        ...extra,
    });
}

/**
 * `wagmiMock` for a connected wallet on a page whose reads go through the
 * event cache: nothing is watched, read or written through wagmi's contract
 * hooks.
 */
export function idleContractsWagmiMock(address: () => string | undefined) {
    return wagmiMock({ address }, {
        useWatchContractEvent: () => undefined,
        useReadContract: () => ({ data: undefined }),
        useWriteContract: () => ({}),
        useWaitForTransactionReceipt: () => ({}),
    });
}

/**
 * The two write hooks for `extra`, as wagmi answers them before anything is
 * sent: no hash, nothing pending, no receipt. `write` is read on every call
 * and answers the wallet's send (`writeContractAsync`), so a test that
 * replaces its spy before each case (a hoisted `w.write`) is sent through
 * the new one:
 *
 *     wagmiMock({ address: () => w.address, client: () => w.client }, writeHooks(() => w.write))
 */
export function writeHooks(write: () => unknown) {
    return {
        useWriteContract: () => ({ writeContractAsync: write(), data: undefined, isPending: false, error: null }),
        useWaitForTransactionReceipt: () => ({ isLoading: false, isSuccess: false, data: undefined }),
    };
}
