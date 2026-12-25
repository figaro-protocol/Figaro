import { decodeEventLog, encodeAbiParameters, encodeEventTopics, type Abi, type Hex } from "viem";
import { KEY_REGISTRY_ABI } from "@figaro-protocol/sdk";
import { eventBytes } from "../lib/__fixtures__/coreLogs";

/** A `Registered` event of the list of keys as a node returns it: the topics
 *  and the data the SDK decodes, with viem's decoded `args` beside them. */
export function registeredLog(args: { kind: Hex; key: Hex; contentURI: string; registeredBy?: Hex }) {
    const registeredBy = args.registeredBy ?? `0x${"5e".repeat(20)}`;
    return {
        eventName: "Registered" as const,
        args: { ...args, registeredBy },
        topics: encodeEventTopics({ abi: KEY_REGISTRY_ABI, eventName: "Registered", args: { kind: args.kind, key: args.key, registeredBy } }),
        data: encodeAbiParameters([{ type: "string" }], [args.contentURI]),
    };
}

/** Any event of the list of keys as viem's `getContractEvents` returns it at
 *  `blockNumber`: the topics and data ABI-encoded, and the `args` decoded back
 *  from them. */
export function keyRegistryLog(eventName: string, args: Record<string, unknown>, blockNumber: bigint) {
    const abi = KEY_REGISTRY_ABI as Abi;
    const { topics, data } = eventBytes(abi, eventName, args);
    const decoded = decodeEventLog({ abi, topics: topics as [Hex, ...Hex[]], data });
    return { args: decoded.args, eventName: decoded.eventName, topics, data, blockNumber, logIndex: 0, transactionHash: `0x${"ee".repeat(32)}` };
}
