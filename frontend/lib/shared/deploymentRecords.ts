/**
 * lib/shared/deploymentRecords.ts — the deployments this build lists.
 *
 * A deployment is one set of Figaro's contracts on one chain. Its identity is
 * the chain id and the Core's address, the pair every EIP-712 domain is bound
 * to. A build lists two kinds:
 *
 *   - the PUBLISHED deployment records, `deployments/<chainId>.json`, compiled in. The
 *     deployment record is the source (`deployments/README.md`); a network is added by
 *     adding its deployment record and its import below, never by typing an address.
 *   - the BUILD's own deployment record, read from the `NEXT_PUBLIC_*` variables the
 *     deploy scripts write. It is the site's default, and the only deployment record a
 *     devnet build has.
 *
 * This is the one module that reads a Figaro contract's address from the
 * environment (the devnet's mock tokens are read where they are suggested,
 * `components/members/commonTokens.ts`).
 * Next.js inlines `process.env.NEXT_PUBLIC_*` only when the read is a direct
 * property access, so each one below is a literal.
 */
import type { FigaroDeploymentRecord } from "@figaro-protocol/sdk";
import sepolia from "../../../deployments/11155111.json";

/** A deployment record that names its chain. */
export type DeploymentRecord = FigaroDeploymentRecord & { chainId: number };

/** The published deployment records this build carries. */
export const PUBLISHED_RECORDS: readonly DeploymentRecord[] = [sepolia as DeploymentRecord];

type Address = `0x${string}`;
const address = (value: string | undefined): Address | undefined => (value ? (value as Address) : undefined);

/** The deployment record of the deployment this build was configured for, on `chainId`.
 *  Read at call time, so a test may set a variable. A field the environment
 *  does not set is absent; `figaroCore` is the empty string when unset, as
 *  every reader of an address already treats an unset one. */
export function buildRecord(chainId: number): DeploymentRecord {
    const block = process.env.NEXT_PUBLIC_DEPLOYMENT_BLOCK;
    // The verifiers this deployment replaced, separated by commas: a record
    // lists them under `retiredBatchVerifiers`.
    const retired = (process.env.NEXT_PUBLIC_RETIRED_BATCH_VERIFIERS ?? "")
        .split(",").map((entry) => entry.trim()).filter(Boolean) as Address[];
    return {
        chainId,
        figaroCore: (process.env.NEXT_PUBLIC_FIGARO_CORE || "") as Address,
        attestationCoordinator: address(process.env.NEXT_PUBLIC_ATTESTATION_COORDINATOR),
        keyRegistry: address(process.env.NEXT_PUBLIC_KEY_REGISTRY),
        membersRegistry: address(process.env.NEXT_PUBLIC_MEMBERS_REGISTRY),
        batchVerifier: address(process.env.NEXT_PUBLIC_BATCH_VERIFIER),
        ...(retired.length > 0 ? { retiredBatchVerifiers: retired } : {}),
        witnessSwapAndCommitCoordinator: address(process.env.NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR),
        daoTreasury: address(process.env.NEXT_PUBLIC_DAO_TREASURY),
        deploymentBlock: block ? Number(block) : undefined,
    };
}

/** The variable a build must set for its own deployment record to name the
 *  Core, when it is unset. */
export function missingCoreVariables(): string[] {
    return process.env.NEXT_PUBLIC_FIGARO_CORE ? [] : ["NEXT_PUBLIC_FIGARO_CORE"];
}

/** The unset variables among those a build must set for its own deployment
 *  record to name the list of keys and the members registry. */
export function missingRegistryVariables(): string[] {
    const missing: string[] = [];
    if (!process.env.NEXT_PUBLIC_KEY_REGISTRY) missing.push("NEXT_PUBLIC_KEY_REGISTRY");
    if (!process.env.NEXT_PUBLIC_MEMBERS_REGISTRY) missing.push("NEXT_PUBLIC_MEMBERS_REGISTRY");
    return missing;
}
