/**
 * The revert tables every K4 staked-intent registry shares: the register
 * reverts common to all of them, and the `withdrawDeposit` reverts. Pure
 * functions, with no wallet and no client: each registry's read module
 * (`useClauseRegistry.ts`, `useProcessRegistry.ts`, `useAgreementRegistry.ts`)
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
 * The shared `withdrawDeposit` revert table — the on-chain guards only
 * (registeredBy-only, once-only, must-exist; the commits==resolves gate is
 * off-chain/advisory via `useWithdrawGate`). The registries' tables
 * differed only by noun, so the noun is the parameter; the assembly keeps
 * "composition" for the must-exist case because the binding's identity IS
 * the composition.
 */
export function withdrawRevertMessage(noun: "clause" | "assembly" | "agreement") {
    return (errorName: string | undefined): string | null => {
        switch (errorName) {
            case "AlreadyWithdrawn":
                return `This ${noun}'s registration stake has already been reclaimed.`;
            case "NotRegisteredBy":
                return `Only the wallet that registered this ${noun} can reclaim its registration stake.`;
            case "NotRegistered":
                return noun === "assembly"
                    ? "No registration binding exists for this composition."
                    : `No registration binding exists for this ${noun}.`;
            case "TransferFailed":
                return "The stake refund transfer failed. No state changed — retry.";
            default:
                return null;
        }
    };
}
