/**
 * balanceTrace — one address's balance of one ERC-20 token, read before and
 * after a sequence of calls inside one `eth_simulateV1` block, whose calls
 * run in order on one state. Nothing is sent: the node runs the calls on a
 * copy of its state and answers each call's status and return data.
 *
 * Two readers call it: the policy signer's asset trace (`./signer/daemon.ts`),
 * which measures the wallet's balance around the transaction it is asked to
 * sign, and the token report (`./tokenReport.ts`), which measures a
 * recipient's balance around one simulated transfer.
 *
 * The outcome is one of three:
 *   - `unserved`: the node does not serve `eth_simulateV1` (JSON-RPC
 *     method not found, -32601, or method not supported, -32004);
 *   - `failed`: the node answered with an error, a step reverted inside the
 *     simulation, a step marked as a token transfer was refused by the word it
 *     returned, or the answer had another shape; the reason says which;
 *   - `delta`: the balance after the steps less the balance before.
 */

import { BaseError, encodeFunctionData, numberToHex, type Address, type Hex, type PublicClient } from "viem";
import { ERC20_ABI } from "./outside/abis.js";
import { isBytes32Hex } from "./types.js";

/** The one chain call the trace makes: a client's raw JSON-RPC request. */
export type BalanceTraceClient = Pick<PublicClient, "request">;

/** One call of the simulated block, with the words a failure names it by. */
export interface BalanceTraceStep {
    from: Address;
    to: Address;
    data: Hex;
    value?: bigint;
    /** How a failure names the step, e.g. "the transaction". */
    label: string;
    /** The call is an ERC-20 `transfer` or `transferFrom`: what it returned is
     *  read as the Core reads it (`transferRefusal`). */
    transfer?: true;
}

export type BalanceTrace =
    | { kind: "unserved" }
    /** `readFailed`: the node did not run the calls or answered in another
     *  shape, as opposed to a step the simulation ran and refused. */
    | { kind: "failed"; reason: string; readFailed: boolean }
    | { kind: "delta"; delta: bigint };

/** JSON-RPC codes a node answers with when it does not serve a method:
 *  method not found (-32601) and method not supported (-32004). */
const METHOD_UNSERVED_CODES = new Set([-32601, -32004]);

/** Whether a request failed because the node does not serve its method. */
export function isMethodUnserved(e: unknown): boolean {
    if (!(e instanceof BaseError)) return false;
    return e.walk((err) => METHOD_UNSERVED_CODES.has((err as { code?: unknown }).code as number)) !== null;
}

/** The first line of an error's message; any other thrown value as text. */
export function errorLine(e: unknown): string {
    return e instanceof Error ? e.message.split("\n")[0] : String(e);
}

/** A request's failure in one line: viem's short message and details, or
 *  the first line of any other error. */
export function rpcFailureLine(e: unknown): string {
    const why = e instanceof BaseError
        ? `${e.shortMessage}${e.details ? ` (${e.details})` : ""}`
        : errorLine(e);
    return why.replace(/\s*\n\s*/g, " ");
}

/** One call's result in an `eth_simulateV1` block. */
interface SimulatedCall { status?: unknown; returnData?: unknown; error?: { message?: unknown } }

/** Read a `balanceOf` result: exactly one 32-byte word from a call that
 *  succeeded. Anything else is no balance. */
function balanceWord(call: SimulatedCall | undefined): bigint | null {
    if (call?.status !== "0x1") return null;
    if (!isBytes32Hex(call.returnData)) return null;
    return BigInt(call.returnData);
}

/**
 * Why a simulated `transfer` or `transferFrom` that did not revert is refused
 * by what it returned, or null when it went through. The Core transfers with
 * SafeERC20, which reverts unless the token returned nothing at all, as some
 * tokens do, or a first word equal to 1.
 */
export function transferRefusal(returnData: unknown): string | null {
    if (returnData === "0x") return null;
    const word = typeof returnData === "string" ? returnData.slice(0, 66) : undefined;
    const value = isBytes32Hex(word) ? BigInt(word) : null;
    if (value === 1n) return null;
    return `returned ${value === 0n ? "false" : `${String(word)}, which is no boolean,`} in eth_simulateV1, which the Core's SafeERC20 refuses`;
}

/**
 * `measured`'s balance of `token` before and after `steps`, in one
 * `eth_simulateV1` block against `block` (a block number, or "latest").
 * The two balance reads are sent from `measured`.
 */
export async function traceBalanceDelta(
    client: BalanceTraceClient,
    token: Address,
    measured: Address,
    steps: readonly BalanceTraceStep[],
    block: bigint | "latest" = "latest",
): Promise<BalanceTrace> {
    const balanceOf = {
        from: measured,
        to: token,
        data: encodeFunctionData({ abi: ERC20_ABI, functionName: "balanceOf", args: [measured] }),
    };
    const callCount = steps.length + 2;
    let result: unknown;
    try {
        result = await client.request({
            method: "eth_simulateV1",
            params: [{
                blockStateCalls: [{
                    calls: [
                        balanceOf,
                        ...steps.map((s) => ({ from: s.from, to: s.to, data: s.data, ...(s.value === undefined ? {} : { value: numberToHex(s.value) }) })),
                        balanceOf,
                    ],
                }],
            }, block === "latest" ? "latest" : numberToHex(block)],
        } as never);
    } catch (e) {
        if (isMethodUnserved(e)) return { kind: "unserved" };
        return { kind: "failed", reason: `eth_simulateV1 failed: ${rpcFailureLine(e)}`, readFailed: true };
    }
    const calls = Array.isArray(result) && result.length === 1
        ? (result[0] as { calls?: unknown } | null)?.calls
        : undefined;
    if (!Array.isArray(calls) || calls.length !== callCount) {
        return { kind: "failed", reason: `eth_simulateV1 answered with a shape other than one block of ${callCount} calls`, readFailed: true };
    }
    const answered = calls as SimulatedCall[];
    for (let i = 0; i < steps.length; i++) {
        const call = answered[i + 1];
        if (call?.status !== "0x1") {
            const reason = typeof call?.error?.message === "string" ? `: ${call.error.message}` : "";
            return { kind: "failed", reason: `${steps[i]!.label} reverted in eth_simulateV1${reason}`, readFailed: false };
        }
        const refusal = steps[i]!.transfer === true ? transferRefusal(call.returnData) : null;
        if (refusal !== null) return { kind: "failed", reason: `${steps[i]!.label} ${refusal}`, readFailed: false };
    }
    const before = balanceWord(answered[0]);
    const after = balanceWord(answered[callCount - 1]);
    if (before === null || after === null) {
        return { kind: "failed", reason: "eth_simulateV1 returned no balance of the token before and after the transaction", readFailed: false };
    }
    return { kind: "delta", delta: after - before };
}
