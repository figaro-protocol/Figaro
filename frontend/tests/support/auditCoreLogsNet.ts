/**
 * /audit/view read from the Core's logs alone: a Core at `CORE` with no batch
 * verifier, a coordinator at `COORDINATOR`, a client that answers no call, and
 * one scan a test answers by event name through `coreLogs.logs`. No wallet is
 * connected unless a test's own stand-in says so, and no new head arrives.
 */
import { vi } from "vitest";
import { CLIENT, COORDINATOR, CORE } from "./parties";

/** The Core's logs, by event name. */
export const coreLogs = { logs: {} as Record<string, unknown[]> };

vi.mock("wagmi", async () => (await import("./wagmiMock")).wagmiMock({ client: () => CLIENT }, {
    useWatchContractEvent: () => undefined,
}));
vi.mock("@/lib/core/eventCache", async () => (await import("./historyViewMock")).coreLogsCacheMock(CORE, () => coreLogs.logs));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("./contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: { core: CORE, batchVerifier: "" }, batchVerifier: () => null, coordinator: () => COORDINATOR,
    }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
