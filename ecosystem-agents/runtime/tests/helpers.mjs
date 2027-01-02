/** Process and server setup, and encoded events, shared by the runtime's tests. */

import { encodeAbiParameters, encodeEventTopics, toHex } from "viem";

/** A spawned child's exit status and everything it wrote, once it closes. */
export function collect(child) {
    return new Promise((resolve) => {
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (c) => (stdout += c));
        child.stderr.on("data", (c) => (stderr += c));
        child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
}

/** `server` listening on a loopback port the system picks. */
export async function listenLoopback(server) {
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    return { port, origin: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
}

/** One event's topics and data as a node returns them: the indexed inputs of
 *  `eventName` in `abi` as topics and the others as data, each read from
 *  `args` by the input's own name. */
export function eventBytes(abi, eventName, args) {
    const item = abi.find((x) => x.type === "event" && x.name === eventName);
    const unindexed = item.inputs.filter((i) => !i.indexed);
    return {
        topics: encodeEventTopics({ abi: [item], eventName, args }),
        data: encodeAbiParameters(unindexed, unindexed.map((i) => args[i.name])),
    };
}

/** `n` as a 32-byte word. */
export const word = (n) => `0x${n.toString(16).padStart(64, "0")}`;

/** One raw log of `eventName`, as a node returns it. */
export function raw(address, abi, eventName, args, blockNumber, logIndex, txIndex) {
    return {
        address,
        ...eventBytes(abi, eventName, args),
        blockNumber: toHex(blockNumber),
        logIndex: toHex(logIndex),
        transactionHash: word(0xf000 + txIndex),
        transactionIndex: "0x0",
        blockHash: word(blockNumber),
        removed: false,
    };
}
