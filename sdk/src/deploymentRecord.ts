/**
 * The published deployment record, and its translation to the addresses the
 * SDK's calls take. It names the contracts of every layer together.
 */

import type { Address, FigaroAddresses } from "./types.js";

/** The key names a PUBLISHED DEPLOYMENT RECORD uses (`deployments/<chainId>.json`).
 *  The record names what Figaro's deploy deployed: the chain, Figaro's own
 *  contracts, the block of the deploy, the program key its batch verifier
 *  pins and the DAO's treasury. It names no contract Figaro
 *  did not deploy and no endpoint: a swap coordinator's router and Permit2 are
 *  read from the coordinator (`readSwapCoordinatorContracts`), and a reader
 *  brings its own endpoint.
 *  The keys are NOT the `FigaroAddresses` field names — `figaroCore` vs `core`,
 *  `tokenAddress` vs `token` — so a record spread verbatim into an SDK call
 *  yields undefined contract addresses. Map it through
 *  `addressesFromDeploymentRecord` instead. Core reads require only the five —
 *  `figaroCore`, `tokenAddress`, `attestationCoordinator`, `keyRegistry`,
 *  `membersRegistry`. The rest are optional and pass through only when present. */
export interface FigaroDeploymentRecord {
    /** The chain the deployment is on. With `figaroCore` it is the
     *  deployment's identity: the pair every EIP-712 domain is bound to. */
    chainId?: number;
    figaroCore: Address;
    /** The guest fingerprint the batch verifier pins. */
    programVKey?: `0x${string}`;
    /** The block the deploy read just before broadcasting: an event scan of
     *  this deployment starts here. */
    deploymentBlock?: number;
    tokenAddress?: Address;
    attestationCoordinator?: Address;
    keyRegistry?: Address;
    membersRegistry?: Address;
    batchVerifier?: Address;
    /** The batch verifiers a verifier-only redeploy replaced
     *  (`scripts/deploy-sepolia.sh`, `VERIFIER_ONLY`). */
    retiredBatchVerifiers?: readonly Address[];
    witnessSwapAndCommitCoordinator?: Address;
    daoTreasury?: Address;
}

/** Map a published deployment record to the SDK's `FigaroAddresses` — the
 *  ONE place the two vocabularies meet. Throws when `figaroCore` is absent:
 *  nothing works without the FigaroCore address, and a silent undefined here
 *  surfaces later as an opaque transport error. */
export function addressesFromDeploymentRecord(record: FigaroDeploymentRecord): FigaroAddresses {
    if (!record.figaroCore) {
        throw new Error("Deployment record has no figaroCore address — not a Figaro deployment record?");
    }
    return {
        core: record.figaroCore,
        ...(record.tokenAddress ? { token: record.tokenAddress } : {}),
        ...(record.attestationCoordinator ? { attestationCoordinator: record.attestationCoordinator } : {}),
        ...(record.keyRegistry ? { keyRegistry: record.keyRegistry } : {}),
        ...(record.membersRegistry ? { membersRegistry: record.membersRegistry } : {}),
        ...(record.batchVerifier ? { batchVerifier: record.batchVerifier } : {}),
        ...(record.retiredBatchVerifiers?.length ? { retiredBatchVerifiers: record.retiredBatchVerifiers } : {}),
        ...(record.witnessSwapAndCommitCoordinator ? { witnessSwapAndCommitCoordinator: record.witnessSwapAndCommitCoordinator } : {}),
        ...(record.daoTreasury ? { daoTreasury: record.daoTreasury } : {}),
    };
}
