/**
 * The page's own deployment, as the comparison reads it: each contract's
 * address from the getter its layer keeps (`lib/core/contracts.ts`,
 * `lib/registries/contracts.ts`, `lib/rewards/contracts.ts`,
 * `lib/composability/contracts.ts`), and every other address the page's
 * deployment record names (Permit2, the swap venue, the treasury) as the
 * deployment record gives it, since no layer keeps a getter for them.
 */
import type { Address } from "viem";
import { pageRecord } from "@/lib/shared/chains";
import { isValidAddress } from "@/lib/shared/evm";
import { deploymentInputOf, type DeploymentInput } from "@/lib/shared/compareRelease";
import { CONTRACTS, getAttestationCoordinator, getBatchVerifier } from "@/lib/core/contracts";
import { getKeyRegistry, getMembersRegistry } from "@/lib/registries/contracts";
import { REWARDS_CONTRACTS, getRpgfMinter, getUsageCounter } from "@/lib/rewards/contracts";
import { getWitnessSwapAndCommitCoordinator } from "@/lib/composability/contracts";

/** The page's deployment, or null when the page's address names a deployment
 *  this site does not list. */
export function pageDeploymentInput(): DeploymentInput | null {
    const record = pageRecord();
    if (!record) return null;
    const fromRecord = deploymentInputOf(record);
    const valid = (a: string): Address | null => (isValidAddress(a) ? a : null);
    const fromGetters: Record<string, Address | null> = {
        figaroCore: valid(CONTRACTS.core),
        attestationCoordinator: getAttestationCoordinator(),
        batchVerifier: getBatchVerifier(),
        keyRegistry: getKeyRegistry(),
        membersRegistry: getMembersRegistry(),
        florinToken: valid(REWARDS_CONTRACTS.florinToken),
        usageCounter: getUsageCounter(),
        rpgfMinter: getRpgfMinter(),
        witnessSwapAndCommitCoordinator: getWitnessSwapAndCommitCoordinator(),
    };
    const addresses: Record<string, Address> = {};
    for (const [key, address] of Object.entries(fromRecord?.addresses ?? {})) {
        if (!(key in fromGetters)) addresses[key] = address;
    }
    for (const [key, address] of Object.entries(fromGetters)) if (address) addresses[key] = address;
    return {
        chainId: record.chainId,
        addresses,
        programVKey: fromRecord?.programVKey ?? null,
        releaseCommit: fromRecord?.releaseCommit ?? null,
    };
}
