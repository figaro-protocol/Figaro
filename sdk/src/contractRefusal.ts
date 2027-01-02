/**
 * Whether a failed read is the contract refusing the call, as opposed to the
 * read failing — the one classifier (`heldValues.ts`, `tokenReport.ts` and the
 * site's `readGetterWord` each ask it).
 *
 * It names the kind of refusal and leaves to each caller which kinds it takes
 * as an answer, because a refusal read where none was given hides a failed
 * read: a list reader ends its list on a revert or the INVALID instruction
 * but not on an answer with no data (an address that is not the contract it
 * expects), while a reader asking whether a function exists takes no data as
 * "no such function" and the INVALID instruction as a read it could not make.
 */

/** How a contract refused a call:
 *  - `revert`: the execution reverted;
 *  - `no-data`: the call answered no data, as an address with no code or a
 *    contract without the function does;
 *  - `invalid-instruction`: the execution ended on the INVALID instruction, as
 *    a contract compiled before Solidity 0.8 does on a failed assertion or a
 *    read past the end of a list;
 *  - `out-of-gas`: the execution spent the gas it was given. It refuses the
 *    call only to a caller that set that limit itself (`planOrderFee`): under
 *    a node's own cap it says nothing of what the contract would answer. */
export type ContractRefusal = "revert" | "no-data" | "invalid-instruction" | "out-of-gas";

/** What a node says when a call ends on the INVALID instruction:
 *  "invalid opcode: INVALID" (Geth, Nethermind, Nitro) or
 *  "EVM error: InvalidFEOpcode" (Reth). An instruction that does not exist
 *  ends a call the same way: "invalid opcode: opcode 0x… not defined" (Geth)
 *  or "EVM error: OpcodeNotFound" (Reth). */
const INVALID_INSTRUCTION = /invalid opcode|InvalidFEOpcode|OpcodeNotFound/i;
/** What a node says when a call spent its gas: "out of gas" (Geth) or
 *  "EVM error: OutOfGas" (Reth). */
const OUT_OF_GAS = /out of gas|OutOfGas/i;
/** What a node says when the execution reverted, under JSON-RPC code 3 or,
 *  from some nodes, another code. */
const EXECUTION_REVERTED = /execution reverted/i;

/** An error and the errors nested under it as `cause`, outermost first, up to
 *  16 of them: viem wraps the node's answer a few deep, and a chain that
 *  closes on itself ends. */
export function errorChain(err: unknown): unknown[] {
    const chain: unknown[] = [];
    for (let e = err; e != null && chain.length < 16; e = (e as { cause?: unknown }).cause) chain.push(e);
    return chain;
}

/** The kind of refusal `err` carries, or null when the read failed (the node,
 *  the transport, a rate limit) and the contract said nothing.
 *
 *  Read along the error's cause chain with no class of viem's, so an error
 *  thrown by another copy of viem than this package's is read the same: by
 *  the error's name, by JSON-RPC code 3, and by the node's own words. When
 *  one chain carries several, no data is named before a revert, a revert
 *  before the INVALID instruction, and that before a spent gas limit: viem names some nodes' INVALID answer a
 *  revert, and that naming stands. */
export function contractRefusal(err: unknown): ContractRefusal | null {
    let reverted = false;
    let noData = false;
    let invalid = false;
    let spent = false;
    for (const e of errorChain(err)) {
        const { name, code, message, details } = e as { name?: unknown; code?: unknown; message?: unknown; details?: unknown };
        const said = [message, details].filter((s): s is string => typeof s === "string");
        if (name === "ContractFunctionZeroDataError") noData = true;
        if (name === "ContractFunctionRevertedError" || code === 3 || said.some((s) => EXECUTION_REVERTED.test(s))) reverted = true;
        if (said.some((s) => INVALID_INSTRUCTION.test(s))) invalid = true;
        if (said.some((s) => OUT_OF_GAS.test(s))) spent = true;
    }
    return noData ? "no-data" : reverted ? "revert" : invalid ? "invalid-instruction" : spent ? "out-of-gas" : null;
}
