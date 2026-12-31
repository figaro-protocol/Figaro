/**
 * The Core's logs as a node returns them, and a client that serves them.
 *
 * A log's topics and data are encoded from `CORE_ABI`, never from a tuple
 * typed here: a change to an event's inputs reaches every test that reads
 * one. `FigaroBatchVerifier` emits the same events under its own address, so
 * a log's place names the address it stands under.
 */
import { vi } from "vitest";
import {
    encodeAbiParameters, encodeEventTopics, toEventSelector,
    type Abi, type AbiEvent, type Address, type Hex, type Log, type PublicClient,
} from "viem";
import { CORE_ABI } from "../src/abis.js";
import type { DiscoveryEvents } from "../src/discovery.js";
import type { CoreEvents } from "../src/state.js";
import type { OrderCommittedEvent } from "../src/types.js";
import { word } from "./hex.js";
import { BUYER, SELLER, TOKEN, ZERO_ADDRESS } from "./parties.js";

/** The Core's decoded events with no event in them, but for those `overrides` gives. */
export function coreEvents(overrides: Partial<CoreEvents> = {}): CoreEvents {
    return { orderCommitted: [], orderResolved: [], processResolved: [], ...overrides };
}

/** The registries' decoded events with no event in them, but for those `overrides` gives. */
export function noDiscoveryEvents(overrides: Partial<DiscoveryEvents> = {}): DiscoveryEvents {
    return {
        clauseRegistered: [], clauseWithdrawn: [], memberRegistered: [], memberWithdrawn: [],
        processDesignRegistered: [], processDesignWithdrawn: [], agreementRegistered: [], agreementWithdrawn: [],
        ...overrides,
    };
}

/** A decoded `OrderCommitted` event, made up: a root order of one unit between
 *  the tests' buyer and seller in block 1. A test names what it looks at. */
export function madeUpCommitted(over: Partial<OrderCommittedEvent> = {}): OrderCommittedEvent {
    return {
        orderHash: word(1), processId: word(1), buyer: BUYER, seller: SELLER, token: TOKEN,
        payment: 1n, runningTotal: 1n, checkoutHash: word(0), salt: 1n, commitDeadline: 999999999n,
        blockNumber: 1, transactionHash: null,
        ...over,
    };
}

/** The decoded events that resolve a process of one order in block 2: the
 *  order's payouts, and the process's own event under the tests' buyer. */
export function oneOrderResolved(processId: Hex, orderHash: Hex, sellerPayout: bigint, buyerPayout: bigint): Pick<CoreEvents, "orderResolved" | "processResolved"> {
    return {
        orderResolved: [{ orderHash, processId, sellerPayout, buyerPayout, blockNumber: 2 }],
        processResolved: [{ processId, buyer: BUYER, orderCount: 1n, blockNumber: 2 }],
    };
}

/** Where a log stands: its emitter, its block, and its place in the block. */
export interface LogPlace {
    address: Address;
    blockNumber: bigint;
    logIndex?: number;
    transactionHash?: Hex;
}

/** The `{ address, topics, data }` of an event `abi` declares. `args` holds
 *  every input of the event by its name there. */
export function encodeEvent(abi: Abi, address: Address, eventName: string, args: Record<string, unknown>): { address: Address; topics: Hex[]; data: Hex } {
    const event = abi.find((i): i is AbiEvent => i.type === "event" && i.name === eventName);
    if (!event) throw new Error(`the ABI has no event ${eventName}`);
    const missing = event.inputs.filter((i) => !(i.name! in args)).map((i) => i.name);
    if (missing.length > 0) throw new Error(`${eventName}: no value for ${missing.join(", ")}`);
    const unindexed = event.inputs.filter((i) => !i.indexed);
    return {
        address,
        topics: encodeEventTopics({ abi: [event], eventName, args }) as Hex[],
        data: encodeAbiParameters(unindexed, unindexed.map((i) => args[i.name!])),
    };
}

/** `encodeEvent` of one of the Core's events. */
export const encodeCoreEvent = (address: Address, eventName: string, args: Record<string, unknown>) =>
    encodeEvent(CORE_ABI as Abi, address, eventName, args);

function coreLog(at: LogPlace, eventName: string, args: Record<string, unknown>): Log {
    const { address, ...place } = at;
    return { logIndex: 0, ...place, ...encodeCoreEvent(address, eventName, args) } as unknown as Log;
}

/** What an `OrderCommitted` log carries beside the order and its process, unless the test gives its own. */
export const LOGGED_ORDER = {
    buyer: BUYER, seller: SELLER, token: TOKEN, payment: 10n, runningTotal: 10n, checkoutHash: word(0xc0), salt: 1n, commitDeadline: 2n,
};

/** An `OrderCommitted` log. The order and its process are named; every other
 *  field has its value in `LOGGED_ORDER` unless the test gives its own. */
export function orderCommittedLog(
    at: LogPlace,
    order: { orderHash: Hex; processId: Hex } & Partial<typeof LOGGED_ORDER>,
): Log {
    return coreLog(at, "OrderCommitted", { ...LOGGED_ORDER, ...order });
}

/** An `OrderResolved` log. */
export function orderResolvedLog(
    at: LogPlace,
    order: { orderHash: Hex; processId: Hex; sellerPayout?: bigint; buyerPayout?: bigint },
): Log {
    return coreLog(at, "OrderResolved", { sellerPayout: 10n, buyerPayout: 20n, ...order });
}

/** A `ProcessResolved` log. */
export function processResolvedLog(at: LogPlace, process: { processId: Hex; buyer?: Address; orderCount?: bigint }): Log {
    return coreLog(at, "ProcessResolved", { buyer: BUYER, orderCount: 1n, ...process });
}

/** What the Core's `processes(id)` getter answers: buyer, token, running total, active orders. */
export type ProcessSlot = readonly [Address, Address, bigint, bigint];

/**
 * A client over a fixed set of logs.
 *
 * `getLogs` answers the logs in the queried block range, under the queried
 * address, and of the queried events when the query names them: what a node
 * answers. `anyAddress` leaves the address out of it, for a node that answers
 * with another contract's log. `failFirst` makes the first `times` queries
 * throw. `processes` answers the Core's `processes(id)` getter, an unknown id
 * reading as the zero struct, as the mapping does. Every call is recorded.
 */
export function logClient(options: {
    logs?: Log[];
    latest?: bigint;
    anyAddress?: boolean;
    failFirst?: { times: number; error: () => unknown };
    processes?: Record<string, ProcessSlot>;
    chainId?: number;
    gasLimit?: bigint;
} = {}) {
    const { logs = [], latest = 50n, anyAddress = false, failFirst, processes, chainId, gasLimit } = options;
    let failuresLeft = failFirst?.times ?? 0;
    const getLogs = vi.fn(async (query: { address?: Address; fromBlock?: bigint; toBlock?: bigint; events?: readonly unknown[] }) => {
        if (failuresLeft > 0) {
            failuresLeft -= 1;
            throw failFirst!.error();
        }
        const selectors = query.events?.map((e) => toEventSelector(e as Parameters<typeof toEventSelector>[0]));
        return logs.filter((l) =>
            (anyAddress || query.address === undefined || l.address.toLowerCase() === query.address.toLowerCase())
            && (query.fromBlock === undefined || (l.blockNumber as bigint) >= query.fromBlock)
            && (query.toBlock === undefined || (l.blockNumber as bigint) <= query.toBlock)
            && (!selectors || selectors.includes(l.topics[0] as Hex)));
    });
    const readContract = vi.fn(async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
        if (functionName !== "processes" || !processes) throw new Error(`unexpected read ${functionName}`);
        return processes[(args?.[0] as string).toLowerCase()] ?? [ZERO_ADDRESS, ZERO_ADDRESS, 0n, 0n];
    });
    const client = {
        getLogs,
        readContract,
        getBlockNumber: vi.fn(async () => latest),
        getBlock: vi.fn(async () => ({ gasLimit })),
        getChainId: vi.fn(async () => chainId),
    };
    return client as typeof client & PublicClient;
}
