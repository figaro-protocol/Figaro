/**
 * /orders/view over the chain's own logs, the part each test of it writes
 * the same: the `wagmi` stand-in of a page whose order reads go through the
 * event cache. The wallet and the public client stay the test's own, read on
 * every call. Vitest hoists `vi.mock`, so a test reaches it from an async
 * factory:
 *
 *     vi.mock("wagmi", async () => (await import("../support/orderPageChain")).orderPageWagmiMock(() => account.address, () => CLIENT));
 *
 * `extra` adds a hook the test sends through (`useWriteContract`, a signer
 * that records its prompts) and replaces any of these on a name clash.
 * Importing it registers no stand-in. The page's other reads are
 * `./orderPageReads`; the two reads that answer nothing where no test fills
 * them are `./orderPageNothingFiled`.
 */
import { vi } from "vitest";
import { wagmiMock } from "./wagmiMock";

export function orderPageWagmiMock(address: () => string | undefined, client: () => unknown, extra: Record<string, unknown> = {}) {
    return wagmiMock({ address, client }, {
        useWaitForTransactionReceipt: () => ({ isLoading: false, isSuccess: false }),
        useWatchContractEvent: () => undefined,
        useReadContract: () => ({ data: undefined, isLoading: false }),
        useSignTypedData: () => ({ signTypedDataAsync: vi.fn() }),
        ...extra,
    });
}
