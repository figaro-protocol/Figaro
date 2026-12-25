/**
 * The network the graph corpus is read from in the unit tests: a Core, an
 * attestation coordinator and a batch verifier at the addresses of
 * `./parties`, and one
 * scan, `cachedGetLogsMock`, that a test answers by address and event (and
 * `cachedGetReceiptLogsMock`, by transaction). Import it above the module
 * under test:
 *
 *     import { cachedGetLogsMock, CLIENT } from "../support/graphCorpusNet";
 *
 * It stands in for the event cache, the public client, the clause-spec read
 * (loaded, one stable answer) and the swap coordinator (none deployed). A test
 * stands in for `@/lib/core/contracts` itself, with those addresses: which
 * resolvers answer differs by test.
 */
import { vi } from "vitest";
import { PROVENANCE_LEAF_KEY, provenanceContentRef, type Hex } from "@figaro-protocol/sdk";
import "./clauseSpecsLoaded";
import { attestationLog, word } from "../lib/__fixtures__/coreLogs";
import { CHAIN_ID, COORDINATOR, SELLER, VERIFIER } from "./parties";

/** Token metadata is not answered: the rows keep base units and the address.
 *  A test whose contracts answer a read sets `CLIENT.readContract`. */
export const CLIENT: { chain: { id: number }; readContract: (call: { address: string; functionName: string }) => Promise<unknown> } = {
    chain: { id: CHAIN_ID },
    readContract: async () => { throw new Error("no token"); },
};
export const cachedGetLogsMock = vi.fn();
/** The logs of one transaction's receipt. Not answered until a test answers it. */
export const cachedGetReceiptLogsMock = vi.fn();

/** One process attested twice under one clause by one attester: directly, at
 *  the coordinator, and in a batch, at the verifier. */
export const ATTESTED_CLAUSE = word(0xc1a);
const ATTESTED = { processId: word(0xa7), attester: SELLER, clauseId: ATTESTED_CLAUSE };
export const directAttestation = attestationLog({ ...ATTESTED, address: COORDINATOR, blockNumber: 6n, orderHash: word(0x0d1), contentRef: word(0xd1) });
export const batchedAttestation = attestationLog({ ...ATTESTED, address: VERIFIER, blockNumber: 8n, orderHash: word(0x0b1), stage: 1, contentRef: word(0xba) });

/** The attestation of the provenance leaf that names a process's design: its
 *  fingerprint is the provenance content reference of `agreementHash` under
 *  `processDesignHash`. */
export function provenanceAttestation(args: {
    address: string; blockNumber: bigint; orderHash: Hex; processId: Hex; attester: Hex; agreementHash: Hex; processDesignHash: Hex;
}) {
    const { agreementHash, processDesignHash, ...log } = args;
    return attestationLog({ ...log, clauseId: PROVENANCE_LEAF_KEY, contentRef: provenanceContentRef(agreementHash, processDesignHash) });
}

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("./historyViewMock")).historyViewMock(() => CLIENT),
    scanClient: () => CLIENT,
    cachedGetLogs: (...args: unknown[]) => cachedGetLogsMock(...args),
    cachedGetContractEvents: async () => [],
    cachedGetReceiptLogs: (...args: unknown[]) => cachedGetReceiptLogsMock(...args),
}));
vi.mock("@/lib/composability/contracts", () => ({ getWitnessSwapAndCommitCoordinator: () => null }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
