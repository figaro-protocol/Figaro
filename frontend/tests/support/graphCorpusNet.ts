/**
 * The network the graph corpus is read from in the unit tests: a Core, an
 * attestation coordinator and a batch verifier at made-up addresses, and one
 * scan, `cachedGetLogsMock`, that a test answers by address and event. Import
 * it above the module under test:
 *
 *     import { cachedGetLogsMock, CLIENT, CORE, VERIFIER } from "../support/graphCorpusNet";
 *
 * It stands in for the event cache, the public client, the clause-spec read
 * (loaded, one stable answer) and the swap coordinator (none deployed). A test
 * stands in for `@/lib/core/contracts` itself, with the addresses here: which
 * resolvers answer differs by test.
 */
import { vi } from "vitest";

export const CORE = "0x1111111111111111111111111111111111111111";
export const COORDINATOR = "0x3333333333333333333333333333333333333333";
export const VERIFIER = "0x2222222222222222222222222222222222222222";
/** Token metadata is not answered: the rows keep base units and the address. */
export const CLIENT = { chain: { id: 31337 }, readContract: async () => { throw new Error("no token"); } };
export const cachedGetLogsMock = vi.fn();

const SPECS = { version: 0, loaded: true };

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("./historyViewMock")).historyViewMock(() => CLIENT),
    scanClient: () => CLIENT,
    cachedGetLogs: (...args: unknown[]) => cachedGetLogsMock(...args),
    cachedGetContractEvents: async () => [],
    cachedGetReceiptLogs: vi.fn(),
}));
vi.mock("@/lib/composability/contracts", () => ({ getWitnessSwapAndCommitCoordinator: () => null }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => SPECS }));
