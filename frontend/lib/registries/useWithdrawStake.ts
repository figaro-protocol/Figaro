"use client";

/**
 * useWithdrawStake — the `withdrawDeposit` write hook of each K4
 * staked-intent registry: `useWithdrawClause`, `useWithdrawProcessDesign` and
 * `useWithdrawAgreement`. One factory, `createUseWithdrawStake`, builds all
 * three: resolve the registry address, then the shared simulate → send →
 * verify (`simulateWriteVerify`); each registry supplies its own address
 * getter, ABI, not-configured message and revert-message table, so its own
 * errors keep surfacing as its own copy.
 *
 * These hooks need a wallet provider, so they live apart from the registries'
 * read modules (`useClauseRegistry.ts`, `useProcessDesignRegistry.ts`,
 * `useAgreementRegistry.ts`), which import nothing from `wagmi` and which a
 * page with no wallet provider reads through.
 */

import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import type { Abi } from "viem";
import { AGREEMENT_KIND, CLAUSE_KIND, KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, getKeyRegistry } from "@/lib/registries/contracts";
import { requirePresent, simulateWriteVerify } from "@/lib/shared/contractWrite";
import { withdrawRevertMessage } from "@/lib/registries/registryRevertMessages";
import { clauseWithdrawRevertMessage } from "@/lib/registries/useClauseRegistry";

interface WithdrawStakeConfig {
    /** The registry address if configured and well-formed, else null. */
    getRegistry: () => `0x${string}` | null;
    /** The family's kind in the list of keys. */
    kind: `0x${string}`;
    /** The registry's ABI — must declare `withdrawDeposit(bytes32,bytes32)`. */
    abi: Abi;
    /** Thrown verbatim when `getRegistry()` returns null. */
    notConfiguredMessage: string;
    /** Map a decoded revert's errorName to a user-facing message; null falls
     *  through to the shared error-name translation (`simulateWriteVerify`). */
    revertMessage: (errorName: string | undefined) => string | null;
}

/** Build a `useWithdrawX()` hook bound to one registry's config. The
 *  returned function is itself the hook — call it unconditionally at a
 *  component's top level, same as any other hook. */
function createUseWithdrawStake(config: WithdrawStakeConfig) {
    const { getRegistry, kind, abi, notConfiguredMessage, revertMessage } = config;

    return function useWithdrawStake() {
        const client = usePublicClient();
        const { address } = useAccount();
        const { writeContractAsync, isPending } = useWriteContract();

        async function withdraw(key: `0x${string}`): Promise<`0x${string}`> {
            const registry = requirePresent(getRegistry(), notConfiguredMessage);
            const reader = requirePresent(client, "No public client available to submit the withdrawal.");
            const account = requirePresent(address, "Connect a wallet before reclaiming the stake.");

            return simulateWriteVerify({
                client: reader,
                writeContractAsync,
                address: registry,
                abi,
                functionName: "withdrawDeposit",
                args: [kind, key],
                account,
                revertMessage: (errorName) => revertMessage(errorName),
                failureMessage: "The stake was not reclaimed.",
            });
        }

        return { withdraw, isPending };
    };
}

/**
 * Reclaim a clause's registration stake (the list of keys' `withdrawDeposit`).
 * Mirrors `useWithdrawProcessDesign` exactly: the binding is permanent — withdraw
 * only moves the stake and de-surfaces the clause for NEW compositions;
 * committed orders keep resolving under the clause. Gating on in-flight trades is
 * the caller's job via `useWithdrawGate` (advisory, off-chain); this hook is the
 * plain registeredBy-only write. Simulates first to surface a typed revert before
 * opening the wallet, sends, then waits for a `success` receipt. Throws on any
 * failure.
 */
export const useWithdrawClause = createUseWithdrawStake({
    getRegistry: getKeyRegistry,
    kind: CLAUSE_KIND,
    abi: KEY_REGISTRY_ABI,
    notConfiguredMessage: "The list of keys' address is not configured (NEXT_PUBLIC_KEY_REGISTRY).",
    revertMessage: clauseWithdrawRevertMessage,
});

/**
 * Reclaim a process design's registration stake (the list of keys' `withdrawDeposit`).
 * The binding is permanent — withdraw only moves the stake and de-surfaces
 * the process design for NEW orders; committed processes keep resolving. Gating on
 * in-flight trades is the caller's job via `useWithdrawGate` (advisory,
 * off-chain); this hook is the plain registeredBy-only write. Simulates first to
 * surface a typed revert before opening the wallet, sends, then waits for a
 * `success` receipt. Throws on any failure.
 */
export const useWithdrawProcessDesign = createUseWithdrawStake({
    getRegistry: getKeyRegistry,
    kind: PROCESS_DESIGN_KIND,
    abi: KEY_REGISTRY_ABI,
    notConfiguredMessage: "The list of keys' address is not configured (NEXT_PUBLIC_KEY_REGISTRY).",
    revertMessage: withdrawRevertMessage("process design"),
});

/** Reclaim an agreement's registration stake (the list of keys' `withdrawDeposit`).
 *  The binding is permanent; withdraw de-surfaces the agreement for new
 *  compositions while every process design already composed from it keeps reading it.
 *  Consumed by `RegisteredAgreementsReclaim` on the designer landing (gated per
 *  row by `useWithdrawGate({ kind: "agreement", agreementHash })`). */
export const useWithdrawAgreement = createUseWithdrawStake({
    getRegistry: getKeyRegistry,
    kind: AGREEMENT_KIND,
    abi: KEY_REGISTRY_ABI,
    notConfiguredMessage: "The list of keys' address is not configured (NEXT_PUBLIC_KEY_REGISTRY).",
    revertMessage: withdrawRevertMessage("agreement"),
});
