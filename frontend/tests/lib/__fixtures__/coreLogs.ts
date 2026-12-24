/**
 * Encoded Core order-event logs for the order-reader tests: the bytes a node
 * returns, decoded by the SDK's own parsers in the code under test.
 */
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, toEventSelector, type Hex } from "viem";
import { EV_ATTESTATION, EV_ORDER_COMMITTED, EV_ORDER_RESOLVED, EV_ORDER_SELLER, EV_PROCESS_RESOLVED } from "@figaro-protocol/sdk";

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
    const topics = encodeEventTopics({
        abi: [EV_ORDER_COMMITTED],
        eventName: "OrderCommitted",
        args: { orderHash: args.orderHash, processId: args.processId, buyer: args.buyer },
    }) as Hex[];
    const payment = args.payment ?? 10n;
    const data = encodeAbiParameters(
        [
            { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" },
            { type: "bytes32" }, { type: "uint256" }, { type: "uint256" },
        ],
        [
            args.seller,
            "0x00000000000000000000000000000000000000c1",
            payment,
            args.runningTotal ?? payment,
            args.checkoutHash ?? word(0xc4ec),
            1n,
            2_000_000_000n,
        ],
    );
    return {
        address: args.address,
        topics,
        data,
        blockNumber: args.blockNumber,
        logIndex: 0,
        transactionHash: args.orderHash,
        blockHash: word(Number(args.blockNumber)),
    };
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
        topics: encodeEventTopics({ abi: [EV_ORDER_SELLER], eventName: "OrderSeller", args: { orderHash: args.orderHash, seller: args.seller } }) as Hex[],
        data: "0x",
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
    const topics = encodeEventTopics({
        abi: [EV_ATTESTATION],
        eventName: "Attestation",
        args: { orderHash: args.orderHash, processId: args.processId, attester: args.attester },
    }) as Hex[];
    const data = encodeAbiParameters(
        [{ type: "bytes32" }, { type: "uint8" }, { type: "bytes32" }],
        [args.clauseId, args.stage ?? 0, args.contentRef],
    );
    return {
        args: {
            orderHash: args.orderHash, processId: args.processId, attester: args.attester,
            clauseId: args.clauseId, stage: args.stage ?? 0, contentRef: args.contentRef,
        },
        address: args.address, topics, data, blockNumber: args.blockNumber, logIndex: 0,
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
    const topics = encodeEventTopics({
        abi: [EV_ORDER_RESOLVED],
        eventName: "OrderResolved",
        args: { orderHash: args.orderHash, processId: args.processId },
    }) as Hex[];
    const data = encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [args.sellerPayout ?? 10n, args.buyerPayout ?? 20n]);
    return {
        args: {
            orderHash: args.orderHash, processId: args.processId,
            sellerPayout: args.sellerPayout ?? 10n, buyerPayout: args.buyerPayout ?? 20n,
        },
        address: args.address, topics, data, blockNumber: args.blockNumber, logIndex: 0,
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
    const topics = encodeEventTopics({
        abi: [EV_PROCESS_RESOLVED],
        eventName: "ProcessResolved",
        args: { processId: args.processId, buyer: args.buyer },
    }) as Hex[];
    const data = encodeAbiParameters([{ type: "uint256" }], [args.orderCount ?? 1n]);
    return {
        args: { processId: args.processId, buyer: args.buyer, orderCount: args.orderCount ?? 1n },
        address: args.address, topics, data, blockNumber: args.blockNumber, logIndex: 0,
        transactionHash: word(Number(args.blockNumber) + 0xc000), blockHash: word(Number(args.blockNumber)),
    };
}
