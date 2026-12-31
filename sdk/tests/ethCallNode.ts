/**
 * A node that serves `eth_call` and nothing else, for the tests that read a
 * contract through a real viem client: each suite builds its own client over
 * it (`custom(ethCallNode(answer), { retryCount: 0 })`), so this module loads
 * no copy of viem. Beside it, what a node answers to `eth_simulateV1`, for
 * the doubles that serve that method too.
 */

/** A word the call returns, or the error the node answers with. */
export type EthCallAnswer = `0x${string}` | { code: number; message: string; data?: string };

export function ethCallNode(answer: EthCallAnswer) {
    return {
        async request({ method }: { method: string }) {
            if (method !== "eth_call") throw new Error(`unexpected ${method}`);
            if (typeof answer === "string") return answer;
            throw Object.assign(new Error(answer.message), answer);
        },
    };
}

/** One call of an `eth_simulateV1` block that went through and returned `returnData`. */
export const simulatedCall = (returnData: string) => ({ status: "0x1", returnData, gasUsed: "0x5208", logs: [] });

/** The error of a node that does not serve `eth_simulateV1`. */
export const SIMULATE_UNSERVED = { code: -32601, message: "the method eth_simulateV1 does not exist" };
