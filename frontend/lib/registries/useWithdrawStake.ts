"use client";

/**
 * useWithdrawStake — the two steps by which a stake leaves the list of keys.
 * The first, `requestWithdrawal`, is the write hook of each K4 staked-intent
 * registry: `useWithdrawClause`, `useWithdrawProcessDesign` and
 * `useWithdrawAgreement`. One factory, `createUseWithdrawStake`, builds all
 * three: resolve the registry address, then the shared simulate → send →
 * verify (`simulateWriteVerify`); each registry supplies its own address
 * getter, ABI, not-configured message and revert-message table, so its own
 * errors keep surfacing as its own copy. The request withdraws the entry at
 * once and starts the wait. The second, `useStakeClaim`, reads whether the
 * wait is over (`useStakeWait`, which a member's own claim reads too) and sends `withdraw`, which pays the stake to the connected
 * wallet, or to another address the registrant names after its own wallet
 * refused the transfer.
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
import { ABSENT, present, presentValue, unreadOf, type NetworkRead } from "@/lib/shared/networkRead";
import { useStakeWait } from "@/lib/registries/useStakeWait";
import type { WithdrawClauseOrProcessDesign } from "@/lib/registries/withdrawGate";
import { withdrawRevertMessage } from "@/lib/registries/registryRevertMessages";
import { clauseWithdrawRevertMessage } from "@/lib/registries/useClauseRegistry";

interface WithdrawStakeConfig {
    /** The registry address if configured and well-formed, else null. */
    getRegistry: () => `0x${string}` | null;
    /** The family's kind in the list of keys. */
    kind: `0x${string}`;
    /** The registry's ABI — must declare `requestWithdrawal(bytes32,bytes32)`. */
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
                functionName: "requestWithdrawal",
                args: [kind, key],
                account,
                revertMessage: (errorName) => revertMessage(errorName),
                failureMessage: "The withdrawal was not requested.",
            });
        }

        return { withdraw, isPending };
    };
}

/**
 * Reclaim a clause's registration stake (the list of keys' `requestWithdrawal`).
 * Mirrors `useWithdrawProcessDesign` exactly: the binding is permanent — the request
 * only starts the stake's wait and de-surfaces the clause for NEW compositions;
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
 * Reclaim a process design's registration stake (the list of keys' `requestWithdrawal`).
 * The binding is permanent — the request only starts the stake's wait and de-surfaces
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

/** Reclaim an agreement's registration stake (the list of keys' `requestWithdrawal`).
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

/** Where a registration stands in the list of keys, by its family's target. */
function registrationOf(target: WithdrawClauseOrProcessDesign): { kind: `0x${string}`; key: `0x${string}`; noun: "clause" | "agreement" | "process design" } {
    switch (target.kind) {
        case "clause": return { kind: CLAUSE_KIND, key: target.clauseKey, noun: "clause" };
        case "process-design": return { kind: PROCESS_DESIGN_KIND, key: target.processDesignHash, noun: "process design" };
        case "agreement": return { kind: AGREEMENT_KIND, key: target.agreementHash, noun: "agreement" };
    }
}

/** A requested stake the list of keys still holds. `due` is the chain's own
 *  answer (`withdrawable`), never a clock comparison; `releaseAt` is the block
 *  time the wait ends at, `0n` when no stake is held for the entry (never
 *  requested, or already paid), and null when it could not be read beside a
 *  claim the chain says is due. */
export type StakeRelease =
    | { due: true; releaseAt: bigint | null }
    | { due: false; releaseAt: bigint };

/** `releaseAt` and `withdrawable` as one read: due on the chain's word alone,
 *  else known only when both are. */
function releaseRead(releaseAt: NetworkRead<bigint>, due: NetworkRead<boolean>): NetworkRead<StakeRelease> {
    if (due.status === "present" && due.value) return present({ due: true, releaseAt: presentValue(releaseAt) });
    if (due.status === "present" && releaseAt.status === "present") return present({ due: false, releaseAt: releaseAt.value });
    return unreadOf([releaseAt, due]);
}

/**
 * The second step for one registration: the read of its requested stake, and
 * the claim (`withdraw`) that pays it to the connected wallet once the wait is
 * over. `enabled` is false while the entry is live, when there is nothing to
 * read. A failed read is `failed`, never "nothing held".
 */
export function useStakeClaim(target: WithdrawClauseOrProcessDesign | null, enabled: boolean) {
    const registry = getKeyRegistry();
    const client = usePublicClient();
    const { address } = useAccount();
    const { writeContractAsync } = useWriteContract();
    const entry = target ? registrationOf(target) : null;
    const on = Boolean(registry && entry && enabled);
    const { releaseAt, withdrawable, refetch } = useStakeWait(registry, KEY_REGISTRY_ABI as Abi, on && entry ? [entry.kind, entry.key] : undefined);
    const release = on ? releaseRead(releaseAt, withdrawable) : ABSENT;

    /** Claims the stake to the connected wallet, or to `recipient` when the registrant names one. */
    async function claim(recipient?: `0x${string}`): Promise<`0x${string}`> {
        const account = requirePresent(address, "Connect a wallet before reclaiming the stake.");
        const to = recipient ?? account;
        const { kind, key, noun } = requirePresent(entry, "No registration to reclaim a stake for.");
        return simulateWriteVerify({
            client: requirePresent(client, "No public client available to submit the claim."),
            writeContractAsync,
            address: requirePresent(registry, "The list of keys' address is not configured (NEXT_PUBLIC_KEY_REGISTRY)."),
            abi: KEY_REGISTRY_ABI as Abi,
            functionName: "withdraw",
            args: [kind, key, to],
            account,
            revertMessage: withdrawRevertMessage(noun),
            failureMessage: "The stake was not reclaimed.",
        });
    }

    return { release, claim, refetch };
}
