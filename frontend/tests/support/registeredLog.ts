import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { KEY_REGISTRY_ABI } from "@figaro-protocol/sdk";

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
