/**
 * A batch verifier accepts proofs for one program key for good, so a new
 * proof program is a new verifier, and the processes committed through the
 * earlier one stay there until their buyers resolve them. The deployment
 * record keeps each verifier it replaced, and the site reads and acts on all
 * of them (`lib/core/batchVerifiers.ts`).
 *
 * Real: the list of verifiers, the EIP-712 hashing and recovery, the order
 * readers' path of a log. Stood in for: the deployment's addresses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { computeCommitmentProcessId, computeOrderHash, type Commitment } from "@figaro-protocol/sdk";
import { signCommitment } from "../support/signedOrder";
import { CORE, RETIRED_VERIFIER, VERIFIER } from "../support/parties";

const deployment = vi.hoisted(() => ({ core: "", batchVerifier: "" }));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: deployment,
        batchVerifier: () => deployment.batchVerifier || null,
    }));

import { getBatchVerifiers, getRetiredBatchVerifiers, isBatchVerifier, isRetiredBatchVerifier } from "@/lib/core/batchVerifiers";
import { ORDER_EMITTERS, committedOrderLog, type IndexedLog } from "@/lib/core/indexer";
import { readProgramVKey, signedContract, signedPath } from "@/lib/core/relayTransport";
import { committedRowCommitment, commitmentOrderHashes, rowContract } from "@/lib/core/signedCommitment";

const CHAIN = 31337;
const OTHER_CONTRACT = "0x9999999999999999999999999999999999999999" as const;
const signer = privateKeyToAccount(`0x${"0b".repeat(32)}`);
const ROOT: Commitment = {
    processId: `0x${"00".repeat(32)}`, buyer: signer.address, seller: "0x00000000000000000000000000000000000000a1",
    token: "0x00000000000000000000000000000000000000c1", payment: 10n, runningTotal: 10n,
    checkoutHash: `0x${"cc".repeat(32)}`, salt: 1n, commitDeadline: 2_000_000_000n,
};

/** The row an `OrderCommitted` of the root order carries when `contract`
 *  commits it: the root's process id is the one that contract derives. */
function committedRowUnder(contract: `0x${string}`) {
    return { ...ROOT, processId: computeCommitmentProcessId(ROOT, CHAIN, contract), orderHash: computeOrderHash(ROOT, CHAIN, contract) };
}

beforeEach(() => {
    deployment.core = CORE;
    deployment.batchVerifier = VERIFIER;
    vi.stubEnv("NEXT_PUBLIC_RETIRED_BATCH_VERIFIERS", RETIRED_VERIFIER);
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe("the deployment's batch verifiers", () => {
    it("are the live one first, then each it replaced", () => {
        expect(getBatchVerifiers()).toEqual([VERIFIER, RETIRED_VERIFIER]);
        expect(getRetiredBatchVerifiers()).toEqual([RETIRED_VERIFIER]);
        expect(isBatchVerifier(RETIRED_VERIFIER.toUpperCase().replace("0X", "0x"))).toBe(true);
        expect(isRetiredBatchVerifier(RETIRED_VERIFIER)).toBe(true);
        expect(isRetiredBatchVerifier(VERIFIER)).toBe(false);
        expect(isBatchVerifier(OTHER_CONTRACT)).toBe(false);
    });

    it("leave out a malformed entry, a repeat and the live verifier named again", () => {
        vi.stubEnv("NEXT_PUBLIC_RETIRED_BATCH_VERIFIERS", `${RETIRED_VERIFIER}, 0x12, ${VERIFIER},${RETIRED_VERIFIER}`);
        expect(getBatchVerifiers()).toEqual([VERIFIER, RETIRED_VERIFIER]);
    });

    it("are the live one alone when the record names none replaced", () => {
        vi.stubEnv("NEXT_PUBLIC_RETIRED_BATCH_VERIFIERS", "");
        expect(getBatchVerifiers()).toEqual([VERIFIER]);
        expect(getRetiredBatchVerifiers()).toEqual([]);
    });

    it("are those replaced alone when the record names no live verifier", () => {
        deployment.batchVerifier = "";
        expect(getBatchVerifiers()).toEqual([RETIRED_VERIFIER]);
    });
});

describe("a reader reads a replaced verifier beside the live one", () => {
    it("scans the Core, the live verifier and the replaced one", () => {
        expect(ORDER_EMITTERS()).toEqual([CORE, VERIFIER, RETIRED_VERIFIER]);
    });

    it("an order a replaced verifier emitted is on the batch path", () => {
        const orderHash = `0x${"0a".repeat(32)}`;
        const log = { address: RETIRED_VERIFIER, args: { orderHash } } as unknown as IndexedLog;
        expect(committedOrderLog([log], orderHash)?.path).toBe("batch");
        const stranger = { address: OTHER_CONTRACT, args: { orderHash } } as unknown as IndexedLog;
        expect(committedOrderLog([stranger], orderHash)?.path).toBeNull();
    });

    it("matches a signed payload to its commit under every verifier's domain", () => {
        expect(commitmentOrderHashes(ROOT, CHAIN)).toEqual([CORE, VERIFIER, RETIRED_VERIFIER].map((c) => computeOrderHash(ROOT, CHAIN, c)));
    });
});

describe("an order's contract is the one its hash was made under", () => {
    it.each([
        ["the live verifier", VERIFIER],
        ["a replaced verifier", RETIRED_VERIFIER],
    ])("a row %s committed is held by it, and its root's id is restored under it", (_name, contract) => {
        const row = committedRowUnder(contract);
        expect(rowContract(row, CHAIN, "batch")).toBe(contract);
        expect(committedRowCommitment(row, CHAIN, "batch")).toEqual(ROOT);
    });

    it("a row a contract outside the deployment committed is held by none, and nothing is built on it", () => {
        const row = committedRowUnder(OTHER_CONTRACT);
        expect(rowContract(row, CHAIN, "batch")).toBeNull();
        expect(committedRowCommitment(row, CHAIN, "batch")).toBeNull();
    });

    it("a row of a replaced verifier is not a direct-path row", () => {
        expect(rowContract(committedRowUnder(RETIRED_VERIFIER), CHAIN, "direct")).toBeNull();
        expect(rowContract(committedRowUnder(CORE), CHAIN, "direct")).toBe(CORE);
    });

    it("a replaced verifier the record no longer names holds nothing here", () => {
        vi.stubEnv("NEXT_PUBLIC_RETIRED_BATCH_VERIFIERS", "");
        expect(rowContract(committedRowUnder(RETIRED_VERIFIER), CHAIN, "batch")).toBeNull();
    });
});

describe("a signature names the contract it was made for", () => {
    const signFor = (contract: `0x${string}`) => signCommitment(signer, ROOT, contract);

    it("under a replaced verifier's domain it names the batch path and that verifier", async () => {
        const signature = await signFor(RETIRED_VERIFIER);
        expect(await signedContract(ROOT, signature, signer.address, CHAIN)).toEqual({ path: "batch", contract: RETIRED_VERIFIER });
        expect(await signedPath(ROOT, signature, signer.address, CHAIN)).toBe("batch");
    });

    it("under the live verifier's domain it names the live verifier", async () => {
        expect(await signedContract(ROOT, await signFor(VERIFIER), signer.address, CHAIN)).toEqual({ path: "batch", contract: VERIFIER });
    });

    it("under FigaroCore's domain it names the Core", async () => {
        expect(await signedContract(ROOT, await signFor(CORE), signer.address, CHAIN)).toEqual({ path: "direct", contract: CORE });
    });

    it("under any other contract's domain it names none", async () => {
        expect(await signedContract(ROOT, await signFor(OTHER_CONTRACT), signer.address, CHAIN)).toBeNull();
    });
});

describe("a relay for a replaced verifier is checked against that verifier's key", () => {
    it("reads the key at the verifier named, and at the live one when none is", async () => {
        const readContract = vi.fn(async () => `0x${"5a".repeat(32)}`);
        await readProgramVKey({ readContract }, RETIRED_VERIFIER);
        expect(readContract).toHaveBeenLastCalledWith(expect.objectContaining({ address: RETIRED_VERIFIER, functionName: "programVKey" }));
        await readProgramVKey({ readContract });
        expect(readContract).toHaveBeenLastCalledWith(expect.objectContaining({ address: VERIFIER, functionName: "programVKey" }));
    });
});
