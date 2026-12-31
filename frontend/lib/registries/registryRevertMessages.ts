/**
 * The revert tables every K4 staked-intent registry shares: the register
 * reverts common to all of them, and the two withdrawal steps' reverts. Pure
 * functions, with no wallet and no client: each registry's read module
 * (`useClauseRegistry.ts`, `useProcessDesignRegistry.ts`, `useAgreementRegistry.ts`)
 * builds its own tables on them, and the withdraw hooks
 * (`useWithdrawStake.ts`) take the withdraw table from here.
 */

import type { RevertMessage } from "@/lib/shared/errors";

/**
 * The register/publish reverts every registry shares — the stake that changed
 * between read and send, and the empty pin — as a message, or null for a
 * revert only one registry has. Each register translator's table ends in it.
 */
export function sharedRegisterRevertMessage(
    errorName: string | undefined,
    args: readonly unknown[] | undefined,
): string | null {
    switch (errorName) {
        case "WrongDeposit": {
            const provided = (args?.[0] as bigint | undefined)?.toString() ?? "?";
            const required = (args?.[1] as bigint | undefined)?.toString() ?? "?";
            return `Registration stake mismatch (provided ${provided} wei, required ${required} wei). The stake amount changed between the read and the send — retry.`;
        }
        case "EmptyContentURI":
            return "The IPFS pin returned an empty URI.";
        default:
            return null;
    }
}

/**
 * The `register` revert table of an entry in the list of keys (`KeyRegistry`): the two
 * reverts every kind shares by name, `AlreadyRegistered` and `ZeroKey`, worded by the
 * kind's own reader, then the reverts every registry shares.
 */
export function keyRegisterRevertMessage(alreadyRegistered: string, zeroKey: string): RevertMessage {
    return (name, args) => {
        switch (name) {
            case "AlreadyRegistered":
                return alreadyRegistered;
            case "ZeroKey":
                return zeroKey;
            default:
                return sharedRegisterRevertMessage(name, args);
        }
    };
}

/**
 * What a claim says when the registry's transfer of the stake was refused
 * (`TransferFailed`). An account controlled by a key alone always receives
 * the native token, so the refusal comes from code: the wallet's own, or
 * that of the address the wallet entered after a first refusal. The line
 * holds for both. The claim surfaces read this exact line to offer the field for another
 * recipient (`useStakeRecipient`).
 */
export const STAKE_REFUSED =
    "The stake was refused where the registry sent it. Nothing changed. Sent to your own wallet, it was refused by the code your wallet carries: enter another wallet of yours to receive it, or change that code and claim again. Sent to an address you entered, it was refused by that address: enter another.";

/**
 * The shared revert table of the two withdrawal steps, `requestWithdrawal`
 * and `withdraw` — the on-chain guards only (registeredBy-only, once-only,
 * must-exist, the wait; the commits==resolves gate is off-chain/advisory via
 * `useWithdrawGate`). The kinds' tables differ only
 * by noun, so the noun is the parameter: the word a visitor reads for the
 * kind (`docs/LEXICON.md`).
 */
export function withdrawRevertMessage(noun: "clause" | "agreement" | "process design") {
    return (errorName: string | undefined): string | null => {
        switch (errorName) {
            case "AlreadyWithdrawn":
                return `This ${noun} has already been withdrawn.`;
            case "NothingPending":
                return `No stake is held for this ${noun}: it was never requested, or it has already been paid.`;
            case "CooldownActive":
                return "The stake is still locked: the withdrawal cooldown has not elapsed.";
            case "ZeroRecipient":
                return "The stake cannot be paid to the zero address.";
            case "NotRegisteredBy":
                return `Only the wallet that registered this ${noun} can reclaim its registration stake.`;
            case "NotRegistered":
                return `No registration binding exists for this ${noun}.`;
            case "TransferFailed":
                return STAKE_REFUSED;
            default:
                return null;
        }
    };
}
