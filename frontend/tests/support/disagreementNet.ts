/**
 * A page whose endpoint can disagree with the wallet's own service: the
 * page's scans read `state.page`, a second history reader over `state.second`
 * (`second()`) stands for the wallet's service, and the two logs below are
 * what either holds. Import it above the module under test:
 *
 *     import { dropped, kept, second, state } from "../support/disagreementNet";
 *
 * It stands in for the public client and the contracts, and takes the second
 * reader away after each test.
 */
import { afterEach, vi } from "vitest";
import { orderCommittedLog, word, type FixtureLog } from "../lib/__fixtures__/coreLogs";
import { setSecondHistoryReader, type SecondHistoryReaderClient } from "@/lib/core/eventCache";
import { activeChain } from "@/lib/shared/chains";
import { logService } from "./scanEndpoint";
import { BUYER, SELLER } from "./parties";

const { CORE, VERIFIER } = vi.hoisted(() => ({
    CORE: "0x1111111111111111111111111111111111111d01",
    VERIFIER: "0x2222222222222222222222222222222222222d02",
}));

/** The logs each service holds, and the chain both answer for. */
const state = vi.hoisted(() => ({ page: [] as unknown[], second: [] as unknown[], chain: 0 }));

vi.mock("@/lib/shared/publicClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/publicClient")>()),
    publicClient: (await import("./scanEndpoint")).logService(() => state.page, () => state.chain),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("./contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER } }));

state.chain = activeChain.id;

export { state };
/** An order both services hold, and one the page's endpoint may drop. */
export const kept: FixtureLog = orderCommittedLog({ address: CORE, blockNumber: 400n, orderHash: word(0x40), processId: word(0x41), buyer: BUYER, seller: SELLER });
export const dropped: FixtureLog = orderCommittedLog({ address: CORE, blockNumber: 200n, orderHash: word(0x20), processId: word(0x21), buyer: BUYER, seller: SELLER });

/** The wallet's service, as a second history reader reads it. */
export const second = () => logService(() => state.second, () => state.chain) as unknown as SecondHistoryReaderClient;

afterEach(() => setSecondHistoryReader(null));
