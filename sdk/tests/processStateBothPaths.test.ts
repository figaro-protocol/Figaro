/**
 * A process is read whichever path made it. The Core's `processes(id)` getter
 * answers a process made on the direct path; for one made on the batch path it
 * answers zeros for good, and `FigaroBatchVerifier` keeps no getter. The
 * verifier emits the Core's own `OrderCommitted` and `OrderResolved` under its
 * own address, so the batch path's state is read from those logs.
 *
 * The logs are encoded with the Core's ABI, as a node returns them. The client
 * answers the getter from a table and the logs by address and topic.
 */
import { describe, it, expect } from "vitest";
import type { Log } from "viem";
import { buildCommitmentSafe, buildDomain, fetchRunningTotal } from "../src/commitments.js";
import { batchVerifiersOf, readProcessState } from "../src/events.js";
import { readProcessResolveCapacity, assertOrderFitsResolveCap } from "../src/gasCeilings.js";
import type { Address, Hex } from "../src/types.js";
import { logClient, orderCommittedLog, orderResolvedLog, type ProcessSlot } from "./coreLogs.js";
import { word } from "./hex.js";
import { BUYER, CHAIN_ID, CORE, RETIRED_VERIFIER, SELLER, TOKEN, VERIFIER } from "./parties.js";

const MAINNET_GAS_LIMIT = 30_000_000n;

const BATCHED = word(0xba7c);
const OTHER_BATCHED = word(0xba7d);
const DIRECT = word(0xd1ec);
const NOWHERE = word(0x0404);

/** An `OrderCommitted` log of order `orderN` of `processId`, under `address`. */
const committedLog = (address: Address, processId: Hex, orderN: number, payment: bigint, runningTotal: bigint, blockNumber: bigint): Log =>
    orderCommittedLog(
        { address, blockNumber, logIndex: orderN, transactionHash: word(0x7000 + orderN) },
        { orderHash: word(orderN), processId, payment, runningTotal },
    );

/** An `OrderResolved` log of order `orderN` of `processId`, under `address`. */
const resolvedLog = (address: Address, processId: Hex, orderN: number, blockNumber: bigint): Log =>
    orderResolvedLog({ address, blockNumber, logIndex: 100 + orderN }, { orderHash: word(orderN), processId });

/** The Core's getter answers from `processes`, and the logs are served by
 *  address, range and event. */
const mockClient = (processes: Record<string, ProcessSlot>, logs: Log[]) => logClient({ processes, logs, gasLimit: MAINNET_GAS_LIMIT });

// BATCHED: three orders landed through batches, payments 100, 40 and 25, so
// running totals 100, 140 and 165; none resolved. OTHER_BATCHED: one order,
// resolved. DIRECT: open on the Core with two orders at 700. The Core also
// emits a log for DIRECT, which the batch read never takes.
const STATE = { [DIRECT]: [BUYER, TOKEN, 700n, 2n] as const };
const LOGS = [
    committedLog(VERIFIER, BATCHED, 1, 100n, 100n, 10n),
    committedLog(VERIFIER, OTHER_BATCHED, 2, 900n, 900n, 10n),
    committedLog(VERIFIER, BATCHED, 3, 40n, 140n, 12n),
    resolvedLog(VERIFIER, OTHER_BATCHED, 2, 13n),
    committedLog(VERIFIER, BATCHED, 4, 25n, 165n, 14n),
    committedLog(CORE, DIRECT, 5, 999n, 999n, 15n),
];
const READ = { batchVerifier: VERIFIER, fromBlock: 0n };

describe("a process on a verifier the deployment replaced", () => {
    // EARLIER: two orders landed through the replaced verifier, payments 60
    // and 15, the first resolved; the live verifier never saw the process.
    const EARLIER = word(0xea71);
    const EARLIER_LOGS = [
        ...LOGS,
        committedLog(RETIRED_VERIFIER, EARLIER, 6, 60n, 60n, 4n),
        committedLog(RETIRED_VERIFIER, EARLIER, 7, 15n, 75n, 5n),
        resolvedLog(RETIRED_VERIFIER, EARLIER, 6, 6n),
    ];
    const BOTH = { ...READ, retiredBatchVerifiers: [RETIRED_VERIFIER] };

    it("is read from that verifier's logs, and the state names the verifier that holds it", async () => {
        const client = mockClient(STATE, EARLIER_LOGS);
        await expect(readProcessState(client, CORE, EARLIER, BOTH)).resolves.toEqual({
            processId: EARLIER, path: "batch", rootBuyer: BUYER, token: TOKEN,
            runningTotal: 75n, activeOrderCount: 1n, batchVerifier: RETIRED_VERIFIER,
        });
    });

    it("a process on the live verifier names the live verifier", async () => {
        const client = mockClient(STATE, EARLIER_LOGS);
        const state = await readProcessState(client, CORE, BATCHED, BOTH);
        expect(state.batchVerifier).toBe(VERIFIER);
        expect(state.runningTotal).toBe(165n);
    });

    it("is unknown to a reader that is not given the replaced verifier", async () => {
        const client = mockClient(STATE, EARLIER_LOGS);
        const state = await readProcessState(client, CORE, EARLIER, READ);
        expect(state.path).toBeNull();
        expect(state.runningTotal).toBe(0n);
    });

    it("the verifiers read are the live one, then each replaced one, once", () => {
        expect(batchVerifiersOf({ batchVerifier: VERIFIER, retiredBatchVerifiers: [RETIRED_VERIFIER, VERIFIER, RETIRED_VERIFIER] }))
            .toEqual([VERIFIER, RETIRED_VERIFIER]);
        expect(batchVerifiersOf({ retiredBatchVerifiers: [RETIRED_VERIFIER] })).toEqual([RETIRED_VERIFIER]);
        expect(batchVerifiersOf({})).toEqual([]);
    });

    it("a list edited by hand names no verifier where an entry is no address, or the list is no list", () => {
        const record = (retiredBatchVerifiers: unknown) => ({ batchVerifier: VERIFIER, retiredBatchVerifiers }) as Parameters<typeof batchVerifiersOf>[0];
        expect(batchVerifiersOf(record(["0x12", RETIRED_VERIFIER, 7, null]))).toEqual([VERIFIER, RETIRED_VERIFIER]);
        expect(batchVerifiersOf(record(RETIRED_VERIFIER))).toEqual([VERIFIER]);
        expect(batchVerifiersOf(record({ 0: RETIRED_VERIFIER }))).toEqual([VERIFIER]);
    });
});

describe("fetchRunningTotal reads a process on either path", () => {
    it("returns the latest landed running total of a process the Core does not know", async () => {
        const client = mockClient(STATE, LOGS);
        await expect(fetchRunningTotal(client, CORE, BATCHED, READ)).resolves.toBe(165n);
    });

    it("returns the largest running total of a node that answers its logs out of chain order", async () => {
        const client = mockClient(STATE, [...LOGS].reverse());
        await expect(fetchRunningTotal(client, CORE, BATCHED, READ)).resolves.toBe(165n);
    });

    it("answers a direct process from the Core's getter, never the verifier's logs", async () => {
        const client = mockClient(STATE, LOGS);
        await expect(fetchRunningTotal(client, CORE, DIRECT, READ)).resolves.toBe(700n);
        expect(client.getLogs).not.toHaveBeenCalled();
    });

    it("answers zero for a process neither contract knows", async () => {
        const client = mockClient(STATE, LOGS);
        await expect(fetchRunningTotal(client, CORE, NOWHERE, READ)).resolves.toBe(0n);
        await expect(fetchRunningTotal(client, CORE, NOWHERE)).resolves.toBe(0n);
    });
});

describe("buildCommitmentSafe builds a further order of a batched process", () => {
    it("sets runningTotal to the landed total plus the payment, the proof program's rule", async () => {
        const client = mockClient(STATE, LOGS);
        const payment = 35n;
        const { commitment } = await buildCommitmentSafe(
            client,
            { core: CORE, batchVerifier: VERIFIER },
            {
                processId: BATCHED, buyer: BUYER, seller: SELLER, token: TOKEN, payment,
                checkoutHash: word(0xc4ec), salt: 1n, commitDeadline: 2_000_000_000n,
            },
            buildDomain(CHAIN_ID, VERIFIER),
            { fromBlock: 0n },
        );
        // The proof program (prover/lib) refuses a sub-order unless its
        // running total equals the process's running total plus its payment.
        const previous = 165n;
        expect(commitment.runningTotal).toBe(previous + payment);
    });
});

describe("readProcessResolveCapacity reads a process on either path", () => {
    it("counts the open orders of a batched process: committed less resolved", async () => {
        const capacity = await readProcessResolveCapacity(mockClient(STATE, LOGS), CORE, BATCHED, undefined, READ);
        expect(capacity).toEqual({ activeOrderCount: 3, cap: 221, remaining: 218 });
        const closed = await readProcessResolveCapacity(mockClient(STATE, LOGS), CORE, OTHER_BATCHED, undefined, READ);
        expect(closed.activeOrderCount).toBe(0);
    });

    it("answers a direct process from the Core's getter", async () => {
        const client = mockClient(STATE, LOGS);
        const capacity = await readProcessResolveCapacity(client, CORE, DIRECT, undefined, READ);
        expect(capacity.activeOrderCount).toBe(2);
        expect(client.getLogs).not.toHaveBeenCalled();
    });

    it("answers no active order for a process neither contract knows", async () => {
        const capacity = await readProcessResolveCapacity(mockClient(STATE, LOGS), CORE, NOWHERE, undefined, READ);
        expect(capacity.activeOrderCount).toBe(0);
    });

    it("refuses a batched order past the ceiling counted from the verifier's logs", async () => {
        // 221 landed orders of one batched process, none resolved: one more passes the ceiling.
        const full = Array.from({ length: 221 }, (_, i) => committedLog(VERIFIER, BATCHED, 1000 + i, 1n, BigInt(i + 1), 10n));
        await expect(assertOrderFitsResolveCap(mockClient(STATE, full), CORE, BATCHED, undefined, READ))
            .rejects.toThrow(/permanently unresolvable/);
    });
});
