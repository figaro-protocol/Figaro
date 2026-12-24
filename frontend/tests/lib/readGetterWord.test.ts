/**
 * readGetterWord — a getter's word, or why there is none.
 *
 * Proves: the word a getter answers is present; a revert (under code 3, or in
 * a node's words under another code) and an answer with no data read as
 * absent, the contract's own refusal; a call that ends on the INVALID
 * instruction, a rate limit and a node that is down read as failed, never as
 * a getter the contract lacks. The kinds are the SDK's `contractRefusal`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicClient, custom, type Hex } from "viem";
import { readGetterWord } from "@/lib/shared/readDeployedCode";

const AT = "0x00000000000000000000000000000000000000a1" as const;
const WORD = `0x${"00".repeat(31)}2a` as Hex;

function clientAnswering(answer: Hex | { code: number; message: string; data?: string }) {
    return createPublicClient({
        transport: custom({
            async request({ method }: { method: string }) {
                if (method !== "eth_call") throw new Error(`unexpected ${method}`);
                if (typeof answer === "string") return answer;
                throw Object.assign(new Error(answer.message), answer);
            },
        }, { retryCount: 0 }),
    });
}

describe("readGetterWord", () => {
    afterEach(() => vi.restoreAllMocks());

    it("answers the getter's word", async () => {
        expect(await readGetterWord(clientAnswering(WORD), AT, "CORE")).toEqual({ status: "present", value: WORD });
    });

    it.each([
        ["a revert under code 3", { code: 3, message: "execution reverted", data: "0x" }],
        ["a revert a node words under code -32000", { code: -32000, message: "execution reverted" }],
        ["an answer with no data", "0x"],
    ] as const)("%s is the contract's refusal: absent", async (_what, answer) => {
        expect(await readGetterWord(clientAnswering(answer as never), AT, "CORE")).toEqual({ status: "absent" });
    });

    it.each([
        ["Geth's INVALID instruction", { code: -32000, message: "invalid opcode: INVALID" }],
        ["Reth's INVALID instruction", { code: -32003, message: "EVM error: InvalidFEOpcode" }],
        ["a rate limit", { code: -32005, message: "too many requests" }],
        ["a node that is down", { code: -32000, message: "connection refused" }],
    ])("%s is a read that reached no answer: failed, never absent", async (_what, answer) => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        expect(await readGetterWord(clientAnswering(answer), AT, "CORE")).toEqual({ status: "failed" });
    });
});
