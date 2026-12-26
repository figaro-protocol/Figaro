/**
 * A node that serves `eth_call` and nothing else, for the tests that read a
 * contract through a real viem client: each suite builds its own client over
 * it (`custom(ethCallNode(answer), { retryCount: 0 })`), so this module loads
 * no copy of viem.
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
