"use client";

/**
 * useWithdrawStake — the two steps by which a stake leaves the list of keys.
 * The first, `requestWithdrawal`, is the write hook of each kind of
 * entry: `useWithdrawClause`, `useWithdrawProcessDesign` and
 * `useWithdrawAgreement`. One factory, `createUseWithdrawStake`, builds all
 * three: resolve the registry address, then the shared simulate → send →
 * verify (`simulateWriteVerify`); each kind supplies its key kind and the noun
 * its refusals name it by. The request withdraws the entry at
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
import { AGREEMENT_KIND, CLAUSE_KIND, KEY_REGISTRY_ABI, KEY_REGISTRY_UNSET, PROCESS_DESIGN_KIND, getKeyRegistry } from "@/lib/registries/contracts";
import { requirePresent, simulateWriteVerify } from "@/lib/shared/contractWrite";
import { ABSENT, present, presentValue, unreadOf, type NetworkRead } from "@/lib/shared/networkRead";
import { useStakeWait } from "@/lib/registries/useStakeWait";
import type { WithdrawClauseOrProcessDesign } from "@/lib/registries/withdrawGate";
import { withdrawRevertMessage } from "@/lib/registries/registryRevertMessages";

/** What the revert table calls an entry of each kind. */
type KeyNoun = Parameters<typeof withdrawRevertMessage>[0];

/**
 * Build the `useWithdrawX()` hook of one kind of the list of keys. The
 * returned function is itself the hook: call it unconditionally at a
 * component's top level, same as any other hook.
 *
 * Its `requestWithdrawal` asks for the entry's registration stake back. The
 * binding is permanent: the request only starts the stake's wait and
 * de-surfaces the entry for NEW compositions and orders, while committed
 * orders and the process designs already composed from it keep reading it.
 * Gating on in-flight trades is the caller's job via `useWithdrawGate`
 * (advisory, off-chain); this is the plain registeredBy-only write. It
 * simulates first to surface a typed revert before opening the wallet, sends,
 * then waits for a `success` receipt, and throws on any failure.
 */
function createUseWithdrawStake(kind: `0x${string}`, noun: KeyNoun) {
    return function useWithdrawStake() {
        const client = usePublicClient();
        const { address } = useAccount();
        const { writeContractAsync, isPending } = useWriteContract();

        async function requestWithdrawal(key: `0x${string}`): Promise<`0x${string}`> {
            const registry = requirePresent(getKeyRegistry(), KEY_REGISTRY_UNSET);
            const reader = requirePresent(client, "No public client available to submit the withdrawal.");
            const account = requirePresent(address, "Connect a wallet before reclaiming the stake.");

            return simulateWriteVerify({
                client: reader,
                writeContractAsync,
                address: registry,
                abi: KEY_REGISTRY_ABI as Abi,
                functionName: "requestWithdrawal",
                args: [kind, key],
                account,
                revertMessage: withdrawRevertMessage(noun),
                failureMessage: "The withdrawal was not requested.",
            });
        }

        return { requestWithdrawal, isPending };
    };
}

export const useWithdrawClause = createUseWithdrawStake(CLAUSE_KIND, "clause");

export const useWithdrawProcessDesign = createUseWithdrawStake(PROCESS_DESIGN_KIND, "process design");

export const useWithdrawAgreement = createUseWithdrawStake(AGREEMENT_KIND, "agreement");

/** Where a registration stands in the list of keys, by its family's target. */
function registrationOf(target: WithdrawClauseOrProcessDesign): { kind: `0x${string}`; key: `0x${string}`; noun: KeyNoun } {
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
            address: requirePresent(registry, KEY_REGISTRY_UNSET),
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
