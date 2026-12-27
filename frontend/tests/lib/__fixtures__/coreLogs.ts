/**
 * Encoded Core order-event logs for the order-reader tests: the bytes a node
 * returns, decoded by the SDK's own parsers in the code under test. Each
 * event's topics and data are encoded over the inputs the SDK's ABI gives it,
 * never over a tuple typed here: a change to an event's inputs reaches every
 * log below.
 */
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, getAbiItem, toEventSelector, type Abi, type Hex } from "viem";
import { ATTESTATION_COORDINATOR_ABI, CORE_ABI, type EV_ORDER_COMMITTED } from "@figaro-protocol/sdk";

export interface FixtureLog {
    /** The decoded arguments the event cache attaches to each row it returns. */
    args?: Record<string, unknown>;
    address: string;
    topics: Hex[];
    data: Hex;
    blockNumber: bigint;
    logIndex: number;
    transactionHash: Hex;
    blockHash: Hex;
}

export const word = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}` as Hex;

/** One event's topics and data as a node returns them: the indexed inputs of
 *  `eventName` in `abi` as topics and the others as data, each read from
 *  `args` by the input's own name. */
export function eventBytes(abi: Abi, eventName: string, args: Record<string, unknown>): { topics: Hex[]; data: Hex } {
    const item = getAbiItem({ abi, name: eventName }) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
    const unindexed = item.inputs.filter((i) => !i.indexed);
    return {
        topics: encodeEventTopics({ abi, eventName, args } as never) as Hex[],
        data: encodeAbiParameters(unindexed as never, unindexed.map((i) => args[i.name]) as never),
    };
}

const coreEvent = (eventName: string, args: Record<string, unknown>) => eventBytes(CORE_ABI as Abi, eventName, args);

export const selectorOf = (event: unknown): Hex => toEventSelector(event as typeof EV_ORDER_COMMITTED);

export function orderCommittedLog(args: {
    address: string;
    blockNumber: bigint;
    orderHash: Hex;
    processId: Hex;
    buyer: `0x${string}`;
    seller: `0x${string}`;
    payment?: bigint;
    runningTotal?: bigint;
    /** The agreement's merkle root the commitment signs; one shared value when omitted. */
    checkoutHash?: Hex;
}): FixtureLog {
    const payment = args.payment ?? 10n;
    return {
        address: args.address,
        ...coreEvent("OrderCommitted", {
            orderHash: args.orderHash,
            processId: args.processId,
            buyer: args.buyer,
            seller: args.seller,
            token: "0x00000000000000000000000000000000000000c1",
            payment,
            runningTotal: args.runningTotal ?? payment,
            checkoutHash: args.checkoutHash ?? word(0xc4ec),
            salt: 1n,
            commitDeadline: 2_000_000_000n,
        }),
        blockNumber: args.blockNumber,
        logIndex: 0,
        transactionHash: args.orderHash,
        blockHash: word(Number(args.blockNumber)),
    };
}

/** A whole commitment's `OrderCommitted` under `orderHash` as the event cache
 *  returns it: the node's bytes, and the args beside them. */
export function commitmentRow(orderHash: Hex, commitment: object) {
    const args = { orderHash, ...commitment };
    return { args, ...coreEvent("OrderCommitted", args) };
}

/** A row as the event cache returns it: the node's log with the arguments its
 *  bytes decode to under `event`, so the args cannot differ from the bytes. */
export function withArgs<L extends { topics: readonly Hex[]; data: Hex }>(log: L, event: unknown) {
    return {
        ...log,
        args: decodeEventLog({ abi: [event as typeof EV_ORDER_COMMITTED], topics: log.topics as [Hex, ...Hex[]], data: log.data }).args as unknown as Record<string, unknown>,
    };
}

/** The `OrderSeller` log an emitter writes beside an order's `OrderCommitted`. */
export function orderSellerLog(args: { address: string; blockNumber: bigint; orderHash: Hex; seller: `0x${string}` }): FixtureLog {
    return {
        address: args.address,
        ...coreEvent("OrderSeller", { orderHash: args.orderHash, seller: args.seller }),
        blockNumber: args.blockNumber,
        logIndex: 1,
        transactionHash: args.orderHash,
        blockHash: word(Number(args.blockNumber)),
    };
}

/** An `Attestation` log at `address`: the coordinator's own, or the batch verifier's re-emission
 *  (the two share one topic hash, so the address is all that tells them apart). */
export function attestationLog(args: {
    address: string;
    blockNumber: bigint;
    orderHash: Hex;
    processId: Hex;
    attester: `0x${string}`;
    clauseId: Hex;
    stage?: number;
    contentRef: Hex;
}): FixtureLog {
    const decoded = {
        orderHash: args.orderHash, processId: args.processId, attester: args.attester,
        clauseId: args.clauseId, stage: args.stage ?? 0, contentRef: args.contentRef,
    };
    return {
        args: decoded,
        address: args.address, ...eventBytes(ATTESTATION_COORDINATOR_ABI as Abi, "Attestation", decoded), blockNumber: args.blockNumber, logIndex: 0,
        transactionHash: word(Number(args.blockNumber) + 0xa000), blockHash: word(Number(args.blockNumber)),
    };
}

/** An `OrderResolved` log at `address` (the Core's, or the batch verifier's). */
export function orderResolvedLog(args: {
    address: string;
    blockNumber: bigint;
    orderHash: Hex;
    processId: Hex;
    sellerPayout?: bigint;
    buyerPayout?: bigint;
}): FixtureLog {
    const decoded = {
        orderHash: args.orderHash, processId: args.processId,
        sellerPayout: args.sellerPayout ?? 10n, buyerPayout: args.buyerPayout ?? 20n,
    };
    return {
        args: decoded,
        address: args.address, ...coreEvent("OrderResolved", decoded), blockNumber: args.blockNumber, logIndex: 0,
        transactionHash: word(Number(args.blockNumber) + 0xb000), blockHash: word(Number(args.blockNumber)),
    };
}

/** A `ProcessResolved` log at `address` (the Core's, or the batch verifier's). */
export function processResolvedLog(args: {
    address: string;
    blockNumber: bigint;
    processId: Hex;
    buyer: `0x${string}`;
    orderCount?: bigint;
}): FixtureLog {
    const decoded = { processId: args.processId, buyer: args.buyer, orderCount: args.orderCount ?? 1n };
    return {
        args: decoded,
        address: args.address, ...coreEvent("ProcessResolved", decoded), blockNumber: args.blockNumber, logIndex: 0,
        transactionHash: word(Number(args.blockNumber) + 0xc000), blockHash: word(Number(args.blockNumber)),
    };
}

/** One trade as `emitter` emits it: its order committed at block 4, and at
 *  block 9 the order resolved, three payments to the seller and one back to
 *  the buyer, with its process. */
export function resolvedTradeLogs(emitter: string, trade: { orderHash: Hex; processId: Hex; buyer: `0x${string}`; seller: `0x${string}`; payment: bigint }) {
    const { orderHash, processId, buyer, seller, payment } = trade;
    return {
        committed: orderCommittedLog({ address: emitter, blockNumber: 4n, orderHash, processId, buyer, seller, payment }),
        resolved: orderResolvedLog({ address: emitter, blockNumber: 9n, orderHash, processId, sellerPayout: 3n * payment, buyerPayout: payment }),
        processClosed: processResolvedLog({ address: emitter, blockNumber: 9n, processId, buyer }),
    };
}
