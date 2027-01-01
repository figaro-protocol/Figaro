/**
 * contractRefusal — the one reading of a failed read as the contract's
 * refusal, by kind, or as the read's own failure.
 *
 * Proves: a revert is read by viem's name for it, by JSON-RPC code 3 and by
 * the node's words under another code; an answer with no data and the INVALID
 * instruction are each their own kind; an error of another copy of viem (the
 * name with no class of this package's viem) reads the same; a node's own
 * failure is no refusal; and real viem errors over a transport read as the
 * shapes do.
 */
import { describe, expect, it } from "vitest";
import { createPublicClient, custom, parseAbi } from "viem";
import { contractRefusal } from "../src/index.js";
import { ethCallNode, type EthCallAnswer } from "./ethCallNode.js";

const ABI = parseAbi(["function value() view returns (uint256)"]);
const AT = "0x00000000000000000000000000000000000000a1" as const;

/** What viem's `readContract` throws when the node answers `eth_call` so. */
async function thrownBy(answer: EthCallAnswer): Promise<unknown> {
    const client = createPublicClient({ transport: custom(ethCallNode(answer), { retryCount: 0 }) });
    return client.readContract({ address: AT, abi: ABI, functionName: "value" }).then(() => null, (e: unknown) => e);
}

describe("contractRefusal — by the error's shape, with no class of viem's", () => {
    it.each([
        ["viem's name for a revert", { name: "ContractFunctionRevertedError" }, "revert"],
        ["JSON-RPC code 3", { code: 3, message: "Blocked" }, "revert"],
        ["the node's words under another code", { code: -32000, message: "execution reverted" }, "revert"],
        ["the node's words in the details", { details: "execution reverted: paused" }, "revert"],
        ["viem's name for no data", { name: "ContractFunctionZeroDataError" }, "no-data"],
        ["Geth's INVALID", { code: -32000, message: "invalid opcode: INVALID" }, "invalid-instruction"],
        ["Reth's INVALID", { code: -32003, details: "EVM error: InvalidFEOpcode" }, "invalid-instruction"],
        ["Reth's undefined instruction", { code: -32003, details: "EVM error: OpcodeNotFound" }, "invalid-instruction"],
        ["Geth's spent gas limit", { code: -32000, message: "out of gas" }, "out-of-gas"],
        ["Reth's spent gas limit", { code: -32003, details: "EVM error: OutOfGas" }, "out-of-gas"],
    ] as const)("%s", (_what, err, kind) => {
        expect(contractRefusal(err)).toBe(kind);
        // The same under a wrapping error, as viem wraps a cause.
        expect(contractRefusal({ name: "ContractFunctionExecutionError", cause: { cause: err } })).toBe(kind);
        expect(contractRefusal(Object.assign(new Error("read failed"), { cause: err }))).toBe(kind);
    });

    it.each([
        ["a rate limit", { code: -32005, message: "too many requests" }],
        ["an internal error", { code: -32603, message: "missing trie node" }],
        ["a transport that is down", new Error("fetch failed")],
        ["a timeout", { name: "TimeoutError", message: "The request took too long to respond." }],
        ["nothing", undefined],
        ["a string", "execution reverted"],
    ])("%s is the read failing, never a refusal", (_what, err) => {
        expect(contractRefusal(err)).toBeNull();
    });

    it("names no data before a revert, and a revert before the INVALID instruction", () => {
        expect(contractRefusal({ name: "ContractFunctionRevertedError", cause: { name: "ContractFunctionZeroDataError" } })).toBe("no-data");
        expect(contractRefusal({ name: "ContractFunctionRevertedError", details: "EVM error: InvalidFEOpcode" })).toBe("revert");
    });

    it("ends on a cause chain that loops", () => {
        const loop: { message: string; cause?: unknown } = { message: "node down" };
        loop.cause = loop;
        expect(contractRefusal(loop)).toBeNull();
    });
});

describe("contractRefusal — what viem throws over a transport", () => {
    it.each([
        ["a revert under code 3", { code: 3, message: "execution reverted", data: "0x" }, "revert"],
        ["a revert under code -32000 with no data", { code: -32000, message: "execution reverted" }, "revert"],
        ["an answer with no data", "0x", "no-data"],
        ["Geth's INVALID", { code: -32000, message: "invalid opcode: INVALID" }, "invalid-instruction"],
        ["Reth's INVALID", { code: -32003, message: "EVM error: InvalidFEOpcode" }, "invalid-instruction"],
        ["a rate limit", { code: -32005, message: "too many requests" }, null],
        ["a method the node does not serve", { code: -32601, message: "the method eth_call does not exist" }, null],
    ] as const)("%s", async (_what, answer, kind) => {
        const err = await thrownBy(answer as never);
        expect(err).not.toBeNull();
        expect(contractRefusal(err)).toBe(kind);
    });
});
