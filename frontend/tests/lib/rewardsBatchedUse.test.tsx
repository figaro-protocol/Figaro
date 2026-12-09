/**
 * The rewards page counts a use whichever path its process resolved on.
 *
 * `UsageCounter` emits one event, `UsageRecorded`, from its own address on
 * both paths (`src/rewards/UsageCounter.sol`, `_count`). On the direct path a
 * wallet calls `recordUse` after the buyer resolves on `FigaroCore`;
 * on the batch path `FigaroBatchVerifier` calls `applyBatchAccrual` inside the
 * batch's own transaction. A log carries no sender and no transaction `to`, so
 * what tells the two apart in a log is only the process id (derived under the
 * Core's EIP-712 domain on one path and the batch verifier's on the other) and
 * the transaction it sits in. The process itself resolved on `FigaroCore` on
 * the direct path and on `FigaroBatchVerifier` on the batch path: the two
 * paths share no state, so a reader that joins a use with the Core loses the
 * batched one.
 *
 * Here the node answers `eth_getLogs` from raw logs (topics and ABI-encoded
 * data), and viem's own decoder turns them into the rows the event cache
 * returns; the real event cache runs. The counter's views answer from the same
 * logs: the last `UsageRecorded` of a process design in a period carries its
 * tally after that count. The minter's views answer by its rule: period 0
 * counted use, so it releases a thirty-second of the reserve, shared by tally.
 *
 * Only process designs earn: the designer registered two in the process
 * registry, one used on both paths and one only in a batch.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, renderHook, screen, waitFor } from "@testing-library/react";
import {
    encodeAbiParameters,
    encodeEventTopics,
    getAbiItem,
    parseEventLogs,
    toEventSelector,
    type Abi,
    type AbiEvent,
    type Hex,
} from "viem";
import { orderCommittedLog, orderResolvedLog, word } from "./__fixtures__/coreLogs";

const A = vi.hoisted(() => ({
    designer: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as `0x${string}`,
    core: "0x00000000000000000000000000000000000c0e01" as `0x${string}`,
    batchVerifier: "0x00000000000000000000000000000000000b0a01" as `0x${string}`,
    keyRegistry: "0x00000000000000000000000000000000000a5501" as `0x${string}`,
    membersRegistry: "0x00000000000000000000000000000000000e3b01" as `0x${string}`,
    counter: "0x00000000000000000000000000000000000c0c01" as `0x${string}`,
    minter: "0x00000000000000000000000000000000000f1001" as `0x${string}`,
    client: {} as Record<string, unknown>,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => A.designer, client: () => A.client }, {
    useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
// The page's endpoint answers every scan and every point read the page joins
// with a scan; here it is the same node as the wallet's.
vi.mock("@/lib/shared/publicClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/publicClient")>()),
    get publicClient() {
        return A.client;
    },
}));
vi.mock("@/lib/core/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/core/contracts")>();
    return {
        ...actual,
        CONTRACTS: {
            ...actual.CONTRACTS,
            core: A.core,
            batchVerifier: A.batchVerifier,
        },
    };
});
vi.mock("@/lib/registries/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/contracts")>();
    return { ...actual, REGISTRY_CONTRACTS: { ...actual.REGISTRY_CONTRACTS, keyRegistry: A.keyRegistry, membersRegistry: A.membersRegistry }, getKeyRegistry: () => A.keyRegistry };
});
vi.mock("@/lib/rewards/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/rewards/contracts")>();
    return {
        ...actual,
        REWARDS_CONTRACTS: { ...actual.REWARDS_CONTRACTS, usageCounter: A.counter },
        getRpgfMinter: () => A.minter,
        getUsageCounter: () => A.counter,
    };
});
vi.mock("@/lib/shared/viewedWallet", () => ({ useViewedWallet: (connected: unknown) => connected }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "pending" }, refetch: () => undefined }) }));

import {
    EV_PROCESS_RESOLVED,
    KEY_REGISTRY_ABI,
    PROCESS_DESIGN_KIND,
    USAGE_COUNTER_ABI,
} from "@figaro-protocol/sdk";
import { useRpgfRewards } from "@/lib/rewards/useRpgfRewards";
import { RewardsView } from "@/app/(app)/rewards/_components/RewardsView";

const SELLER_DIRECT = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc" as `0x${string}`;
const SELLER_BATCH = "0x90f79bf6eb2c4f870365e785982e1f101e93b906" as `0x${string}`;
/** The direct process's id, derived under `FigaroCore`'s EIP-712 domain. */
const PROCESS_DIRECT = word(0xd1);
/** The batched process's id, derived under `FigaroBatchVerifier`'s domain. */
const PROCESS_BATCH = word(0xb1);
const PROCESS_BATCH_2 = word(0xb2);
const TX_DIRECT_RECORD = word(0xd0d0);
const TX_BATCH = word(0xbabe);

/** A process design used once on each path in period 0, and one used only in a batch. */
const DESIGN_BOTH = `0x${"a1".repeat(32)}` as Hex;
const DESIGN_BATCH_ONLY = `0x${"c1".repeat(32)}` as Hex;

interface RawLog {
    address: `0x${string}`;
    topics: [Hex, ...Hex[]];
    data: Hex;
    blockNumber: bigint;
    logIndex: number;
    transactionHash: Hex;
    transactionIndex: number;
    blockHash: Hex;
    removed: boolean;
}

/** One raw log of `eventName`, as a node returns it: indexed arguments in the
 *  topics, the rest ABI-encoded in the data. */
function raw(
    address: `0x${string}`,
    abi: Abi,
    eventName: string,
    args: Record<string, unknown>,
    at: { blockNumber: bigint; logIndex: number; transactionHash: Hex },
): RawLog {
    const item = getAbiItem({ abi, name: eventName }) as unknown as AbiEvent;
    const topics = encodeEventTopics({ abi, eventName, args } as never) as [Hex, ...Hex[]];
    const unindexed = item.inputs.filter((i) => !i.indexed);
    const data = encodeAbiParameters(unindexed as never, unindexed.map((i) => args[i.name as string]) as never);
    return { address, topics, data, ...at, transactionIndex: 0, blockHash: word(Number(at.blockNumber)), removed: false };
}

const registered = (design: Hex, uri: string, at: { blockNumber: bigint; logIndex: number; transactionHash: Hex }) =>
    raw(A.keyRegistry, KEY_REGISTRY_ABI as Abi, "Registered", { kind: PROCESS_DESIGN_KIND, key: design, registeredBy: A.designer, contentURI: uri }, at);

const USAGE = USAGE_COUNTER_ABI as Abi;
const usage = (
    design: Hex, processId: Hex, seller: `0x${string}`, tally: bigint,
    at: { blockNumber: bigint; logIndex: number; transactionHash: Hex },
) => raw(A.counter, USAGE, "UsageRecorded", { processDesignHash: design, period: 0, processId, seller, tally }, at);

/** The chain: the designer registered two process designs; one process
 *  resolved on `FigaroCore` and its seller was counted by a direct call; two
 *  processes resolved in one batch on `FigaroBatchVerifier`, whose call to the
 *  counter counted their sellers in the same transaction. Each process has
 *  one seller, so each is one `UsageRecorded`. */
const CHAIN: RawLog[] = [
    registered(DESIGN_BOTH, "ipfs://design-both", { blockNumber: 2n, logIndex: 0, transactionHash: word(0x0200) }),
    registered(DESIGN_BATCH_ONLY, "ipfs://design-batch", { blockNumber: 3n, logIndex: 0, transactionHash: word(0x0300) }),
    // Direct path: the buyer's resolve on the Core, then a separate call to
    // `recordUse` (the transaction's `to` is the counter).
    raw(A.core, [EV_PROCESS_RESOLVED] as Abi, "ProcessResolved",
        { processId: PROCESS_DIRECT, buyer: A.designer, orderCount: 1n },
        { blockNumber: 10n, logIndex: 0, transactionHash: word(0x10) }),
    usage(DESIGN_BOTH, PROCESS_DIRECT, SELLER_DIRECT, 1n, { blockNumber: 11n, logIndex: 0, transactionHash: TX_DIRECT_RECORD }),
    // Batch path: one transaction to the batch verifier; it emits the
    // process events itself and the counter emits the counts, from the
    // counter's address, at later log indexes of the same transaction.
    raw(A.batchVerifier, [EV_PROCESS_RESOLVED] as Abi, "ProcessResolved",
        { processId: PROCESS_BATCH, buyer: A.designer, orderCount: 1n },
        { blockNumber: 20n, logIndex: 0, transactionHash: TX_BATCH }),
    raw(A.batchVerifier, [EV_PROCESS_RESOLVED] as Abi, "ProcessResolved",
        { processId: PROCESS_BATCH_2, buyer: A.designer, orderCount: 1n },
        { blockNumber: 20n, logIndex: 1, transactionHash: TX_BATCH }),
    usage(DESIGN_BOTH, PROCESS_BATCH, SELLER_BATCH, 2n, { blockNumber: 20n, logIndex: 2, transactionHash: TX_BATCH }),
    usage(DESIGN_BATCH_ONLY, PROCESS_BATCH_2, SELLER_BATCH, 1n, { blockNumber: 20n, logIndex: 3, transactionHash: TX_BATCH }),
];
const LATEST = 30n;

/** A seller of four processes resolved on the Core, each with one order. The
 *  counter holds a different fact of each: counted already; attributed to no
 *  process design; attributed and used in period 0, which has closed; and
 *  attributed with no count yet. */
const SELLER_STATE = "0x15d34aaf54267db7d7c367839aaf71a00a2c6a65" as `0x${string}`;
const SOLD = { counted: word(0x5001), unattributed: word(0x5002), tooLate: word(0x5003), waiting: word(0x5004) };
Object.values(SOLD).forEach((processId, i) => {
    const at = { address: A.core, orderHash: word(0x6001 + i), processId, blockNumber: 12n + BigInt(i) };
    CHAIN.push(
        orderCommittedLog({ ...at, buyer: A.designer, seller: SELLER_STATE }) as unknown as RawLog,
        orderResolvedLog({ ...at, blockNumber: 16n + BigInt(i) }) as unknown as RawLog,
    );
});
/** The seller's member stake went live at 120 and seasons for 50: its sales
 *  count from 170, after the chain's clock (150). */
const SELLER_LIVE_SINCE = 120n;
const SEASONING = 50n;

/** `eth_getLogs` over CHAIN, decoded the way viem's `getLogs` decodes:
 *  filtered by address, by the event's topic and by block range. The event
 *  comes as viem takes it, `event` or a one-item `events`. */
async function getLogs({ address, event: one, events, fromBlock, toBlock }: {
    address: `0x${string}`; event?: AbiEvent; events?: readonly AbiEvent[]; fromBlock: bigint; toBlock: bigint;
}) {
    const event = (one ?? events?.[0]) as AbiEvent;
    const topic0 = toEventSelector(event);
    const hits = CHAIN.filter((l) =>
        l.address.toLowerCase() === address.toLowerCase()
        && l.topics[0] === topic0
        && l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
    return parseEventLogs({ abi: [event], logs: hits, strict: true });
}

type UsageRow = { processDesignHash: Hex; period: number; tally: bigint };
const usageRows = () => parseEventLogs({ abi: USAGE, logs: CHAIN.filter((l) => l.address === A.counter) })
    .map((l) => l.args as unknown as UsageRow);

/** The counter's state after the logs above: the last `UsageRecorded` of a
 *  (process design, period) carries its tally. */
function tallyOf(design: Hex, period: number): bigint {
    const rows = usageRows().filter((a) => a.processDesignHash.toLowerCase() === design.toLowerCase() && a.period === period);
    return rows[rows.length - 1]?.tally ?? 0n;
}

/** The period's total tally: every process design's last tally in it. */
function totalTallyIn(period: number): bigint {
    const designs = new Set<Hex>();
    for (const r of usageRows()) if (r.period === period) designs.add(r.processDesignHash);
    return [...designs].reduce((sum, d) => sum + tallyOf(d, period), 0n);
}

/** The process design used on both paths counts 2, the batch-only one 1. */
const ALL_COUNTS = 2n + 1n;
/** A thirty-second of the 600M-florin reserve: 18,750,000 florins. */
const RELEASE_0 = (6n * 10n ** 26n) / 32n;

beforeEach(() => {
    A.client = {
        getBlockNumber: async () => LATEST,
        // The chain's clock: period 1 is open, so period 0 is closed.
        getBlock: async () => ({ timestamp: 150n }),
        // The page waits on the chain's blocks for the open period's end.
        watchBlocks: () => () => undefined,
        getLogs,
        readContract: vi.fn(async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
            switch (functionName) {
                case "genesis": return 0n;
                case "periodLength": return 100n;
                case "periodCount": return 256n;
                case "reserve": return 6n * 10n ** 26n;
                case "divisor": return 32n;
                case "released": return 0n;
                case "finalizedThrough": return 0n;
                // Nothing released yet: a period with counted use is allocated a
                // thirty-second of the whole reserve.
                case "allocation": return [totalTallyIn(Number(args?.[0])) > 0n ? RELEASE_0 : 0n, totalTallyIn(Number(args?.[0]))];
                case "periodEnd": return (BigInt(args?.[0] as number) + 1n) * 100n;
                case "minted": return 0n;
                case "periodClosed": return Number(args?.[0]) === 0;
                // This designer holds every count of period 0: all of its allocation.
                case "claimable": return Number(args?.[0]) === 0 ? (RELEASE_0 * ALL_COUNTS) / totalTallyIn(0) : 0n;
                case "registered": return true;
                case "claimed": return false;
                case "members": return A.membersRegistry;
                case "processDesigns": return A.keyRegistry;
                case "seasoning": return SEASONING;
                case "liveSince": return (args?.[0] as string).toLowerCase() === SELLER_STATE ? SELLER_LIVE_SINCE : 1n;
                case "sellerCounted": return args?.[0] === SOLD.counted;
                case "processUse":
                    if (args?.[0] === SOLD.tooLate) return [DESIGN_BOTH, true, 0];
                    if (args?.[0] === SOLD.waiting) return [DESIGN_BATCH_ONLY, false, 0];
                    return [word(0), false, 0];
                // The process design's entry: registered at 2, its stake standing.
                case "standing": return [A.designer, 2n, false];
                case "tallyOf": return tallyOf(args?.[0] as Hex, Number(args?.[1]));
                default: throw new Error(`unexpected read ${functionName}`);
            }
        }),
    };
});

describe("the rewards page counts a use of a process design from a batched trade beside one from the direct path", () => {
    it("the reader lists a process design used on both paths with both counts, and one used only in a batch", async () => {
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const read = result.current.read;
        if (read.status !== "present") throw new Error("unreachable");
        const period = read.value.periods[0];
        const byDesign = new Map(period.accruals.map((a) => [a.processDesignHash.toLowerCase(), a]));
        expect(byDesign.get(DESIGN_BOTH)).toMatchObject({ tally: 2n });
        expect(byDesign.get(DESIGN_BATCH_ONLY)).toMatchObject({ tally: 1n });
        expect(period.myTally).toBe(ALL_COUNTS);
        expect(period.totalTally).toBe(ALL_COUNTS);
        // The release, the allocation and the share, by the rule: 18,750,000
        // florins, all of it this designer's, whose designs hold every count.
        expect(period.allocation).toBe(18_750_000n * 10n ** 18n);
        expect(period.released).toEqual({ status: "present", value: 18_750_000n * 10n ** 18n });
        expect(period.claimable).toBe(18_750_000n * 10n ** 18n);
    });

    it("the page shows both process designs, the shared one with two counts", async () => {
        render(<RewardsView />);
        const both = await screen.findByTestId(`period-accrual-0-${DESIGN_BOTH}`);
        expect(both.textContent).toMatch(/2 counts: one for each seller of each process/);
        const batchOnly = screen.getByTestId(`period-accrual-0-${DESIGN_BATCH_ONLY}`);
        expect(batchOnly.textContent).toMatch(/1 count: one for each seller of each process/);
    });
});

// The join from the chain to a seller's uncounted sales: the seller's orders
// come from encoded OrderCommitted and OrderResolved logs, and the counter,
// the members registry and the list of keys each answer their own read. The
// stake's start, the seasoning time and the clock are three different numbers.
describe("the rewards reader states a seller's standing and each sale the counter has not counted", () => {
    it("reads when the seller's sales count from, and why each uncounted sale waits", async () => {
        const { result } = renderHook(() => useRpgfRewards(SELLER_STATE));
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const read = result.current.read;
        if (read.status !== "present") throw new Error("unreachable");
        const seller = read.value.seller;
        if (seller?.status !== "present") throw new Error("the seller's state was not read");
        expect(seller.value).toMatchObject({ liveSince: 120n, seasoning: 50n, countableAt: 170n, seasoned: false });
        const byProcess = new Map(seller.value.uncounted.map((u) => [u.processId.toLowerCase(), u]));
        expect([...byProcess.keys()].sort()).toEqual([SOLD.unattributed, SOLD.tooLate, SOLD.waiting].sort());
        expect(byProcess.get(SOLD.unattributed)).toMatchObject({ state: "unattributed", processDesignHash: null });
        expect(byProcess.get(SOLD.tooLate)).toMatchObject({ state: "too-late", processDesignHash: DESIGN_BOTH });
        expect(byProcess.get(SOLD.waiting)).toMatchObject({
            state: "deferred", processDesignHash: DESIGN_BATCH_ONLY, deferral: { reason: "seller-not-seasoned" },
        });
    });
});
