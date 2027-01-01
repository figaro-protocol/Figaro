/**
 * What the tests of the write sites share beside the wagmi write hooks
 * (`writeHooks` in `./wagmiMock`): the hash a sent write answers with, the
 * public client a write is simulated and held to its receipt through, that
 * client over the members registry's two reads, and the one commitment the
 * committing sites are handed.
 *
 *     beforeEach(() => {
 *         w.client = writeClient({ readContract: vi.fn(async () => 0n) });
 *         w.write = vi.fn(async () => TX);
 *     });
 *
 * A test's hoisted record (`w`) and the `NEXT_PUBLIC_*` addresses it sets
 * stay in its own `vi.hoisted` block: they are read as the site's modules
 * load, above every import. Constants and builders only: importing this
 * registers no stand-in, and it imports no site module.
 */
import { vi } from "vitest";
import { madeUpCommitment } from "./madeUpCommitment";

/**
 * The addresses a write-site test configures, as its expectations name them.
 * The first three are the `NEXT_PUBLIC_*` values the test's `vi.hoisted` block
 * sets, a literal there because that block runs above this import; the fourth
 * is what its stand-in for `@/lib/composability/contracts` answers.
 */
export const CONFIGURED_CORE = "0x00000000000000000000000000000000000c0e01";
export const CONFIGURED_KEY_REGISTRY = "0x00000000000000000000000000000000000c1a01";
export const CONFIGURED_MEMBERS_REGISTRY = "0x00000000000000000000000000000000000e3b01";
export const CONFIGURED_SWAP_COORDINATOR = "0x00000000000000000000000000000000000c0a01";

/** The wallet a member's writes are sent from: Anvil's second account. */
export const MEMBER_WALLET = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;

/** The hash the wallet answers a sent write with. */
export const TX = `0x${"77".repeat(32)}` as const;

/**
 * A public client whose simulation passes and whose receipt reads success,
 * each a spy. `more` adds the client's other members (`readContract`,
 * `getBlock`, …) and replaces either of the two on a name clash.
 */
export function writeClient<More extends object>(more: More = {} as More) {
    return {
        simulateContract: vi.fn(async (_call?: unknown): Promise<unknown> => ({ request: {} })),
        waitForTransactionReceipt: vi.fn(async (_query?: unknown): Promise<unknown> => ({ status: "success" })),
        ...more,
    };
}

/**
 * `writeClient` over the members registry: `registered` is read on every
 * call and answers the `registered` read; every other read answers the
 * registry's `stake`.
 */
export function membersRegistryClient(registered: () => boolean, stake: bigint) {
    return writeClient({
        readContract: vi.fn(async ({ functionName }: { functionName: string }) => (functionName === "registered" ? registered() : stake)),
    });
}

/** The commitment handed to a committing write site: a payment of 100 units, open until a far deadline. */
export const WRITE_SITE_COMMITMENT = madeUpCommitment({ payment: 100n, runningTotal: 100n, checkoutHash: `0x${"cc".repeat(32)}`, commitDeadline: 9_999_999_999n });

/**
 * `@/lib/shared/ipfsService` with a pin transport that publishes a document at
 * `uri`, after `onPublish` has seen it, and unpins what it is told to, after
 * `onUnpin` has seen it. A test stands it in from an async
 * factory, over the module it imported.
 */
export function publishingIpfsMock<M extends object>(actual: M, onPublish?: (doc: Record<string, unknown>) => void, uri = "ipfs://bafyprofile", onUnpin?: (cid: string) => void) {
    return {
        ...actual,
        DEFAULT_IPFS_SERVICE: {
            publishJSON: async (doc: Record<string, unknown>) => {
                onPublish?.(doc);
                return { uri };
            },
            unpin: async (cid: string) => { onUnpin?.(cid); },
        },
    };
}
