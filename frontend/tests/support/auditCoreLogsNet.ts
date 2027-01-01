/**
 * /audit/view read from the Core's and the coordinator's logs alone: a Core at `CORE` with no batch
 * verifier, a coordinator at `COORDINATOR`, a client that answers no call, and
 * one scan a test answers by event name through `coreLogs.logs`. No wallet is
 * connected unless a test's own stand-in says so, and no new head arrives.
 * Beside it, the two commits every such test reads: the first order of
 * `PROCESS` and an order of another process, each under the checkout hash the
 * test gives.
 */
import { vi } from "vitest";
import type { Hex } from "viem";
import { orderCommittedLog, word } from "../lib/__fixtures__/coreLogs";
import { BUYER, CLIENT, COORDINATOR, CORE, PROCESS, SELLER } from "./parties";

/** The logs of the Core and the coordinator, by event name. */
export const coreLogs = { logs: {} as Record<string, unknown[]> };

export const FIRST_ORDER = word(0x0bd1);
export const OTHER_PROCESS = word(0xba7d);
export const OTHER_ORDER = word(0x0bd9);

/** The commit of the process's first order: block 4, `SELLER` paid 300. */
export const firstOrderLog = (checkoutHash: Hex) =>
    orderCommittedLog({ address: CORE, blockNumber: 4n, orderHash: FIRST_ORDER, processId: PROCESS, buyer: BUYER, seller: SELLER, payment: 300n, checkoutHash });

/** The commit of another process's order: block 6, `SELLER` paid 7. */
export const strangerOrderLog = (checkoutHash: Hex) =>
    orderCommittedLog({ address: CORE, blockNumber: 6n, orderHash: OTHER_ORDER, processId: OTHER_PROCESS, buyer: BUYER, seller: SELLER, payment: 7n, checkoutHash });

vi.mock("wagmi", async () => (await import("./wagmiMock")).wagmiMock({ client: () => CLIENT }, {
    useWatchContractEvent: () => undefined,
}));
// A scan answers the logs its address emitted, so a coordinator's attestation is read beside the Core's commits.
vi.mock("@/lib/core/eventCache", async () => (await import("./historyViewMock")).scanOnceCacheMock(async (_chainId: number, opts: { address: string; eventName: string }) =>
    (coreLogs.logs[opts.eventName] ?? []).filter((log) => (log as { address: string }).address.toLowerCase() === opts.address.toLowerCase())));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("./contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: { core: CORE, batchVerifier: "" }, batchVerifier: () => null, coordinator: () => COORDINATOR,
    }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
