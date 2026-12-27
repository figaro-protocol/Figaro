// The contracts of the Core and of the registries, as the site reaches them:
// FigaroCore, FigaroBatchVerifier and AttestationCoordinator (CommitmentTypes
// is a library and has no address), the list of keys (`KeyRegistry`: one
// deployment holding clauses, agreements and process designs, each entry under
// its kind) and MembersRegistry, plus the agnostic ERC-20.
// Addresses are the page's deployment's: the deployment record the URL names among the
// deployments the build lists, else the build's own (`lib/shared/chains.ts`,
// `pageRecord`). A page whose URL names an unlisted deployment has none.
// ABIs and the registry kinds are re-exported from the canonical SDK
// (@figaro-protocol/sdk).
// The composability layer keeps its contracts' addresses in its own folder
// (`lib/composability/contracts.ts`). This file does not import it.

import { recordAddress, validAddressOrNull } from "@/lib/shared/evm";
import { pageDeployment, pageRecord } from "@/lib/shared/chains";
import { missingBuildRecordVariables } from "@/lib/shared/deploymentRecords";

export {
    CORE_ABI,
    // Generic ERC-20 standard — the core contracts are ERC-20-agnostic, so the
    // token interface lives here too. Not a Figaro contract.
    ERC20_ABI,
    KEY_REGISTRY_ABI,
    MEMBERS_REGISTRY_ABI,
    CLAUSE_KIND,
    AGREEMENT_KIND,
    PROCESS_DESIGN_KIND,
} from "@figaro-protocol/sdk";

export interface CoreContracts {
    /** FigaroCore. */
    core: `0x${string}`;
    /** FigaroBatchVerifier — the Core's batch path. It emits FigaroCore's own
     *  order and process events for every batched order, so the order readers
     *  read it beside `core`. */
    batchVerifier: `0x${string}`;
}

export interface RegistryContracts {
    /** KeyRegistry: the one list of keys, every kind's entries. */
    keyRegistry: `0x${string}`;
    /** MembersRegistry. */
    membersRegistry: `0x${string}`;
}

const record = pageRecord();

export const CONTRACTS: CoreContracts = {
    core: recordAddress(record?.figaroCore),
    batchVerifier: recordAddress(record?.batchVerifier),
};

export const REGISTRY_CONTRACTS: RegistryContracts = {
    keyRegistry: recordAddress(record?.keyRegistry),
    membersRegistry: recordAddress(record?.membersRegistry),
};

/** The FigaroBatchVerifier address if it's a well-formed address, else null:
 *  null means the batch path is unreadable on this network (absence, never
 *  "not resolved"). The canonical parse of the deployment record's `batchVerifier`. */
export function getBatchVerifier(): `0x${string}` | null {
    return validAddressOrNull(CONTRACTS.batchVerifier);
}

/** The single canonical resolver for the AttestationCoordinator address. Every
 *  reader (the attestation action hook, the attestation indexer, the audit timeline)
 *  resolves it here, so its validity is defined in one place. Returns null when
 *  unset or malformed — resolved-empty means the coordinator is unavailable,
 *  never a bad address handed to a contract call. */
export function getAttestationCoordinator(): `0x${string}` | null {
    return validAddressOrNull(recordAddress(record?.attestationCoordinator));
}

/** The list of keys' address if it's a well-formed address, else null. Each
 *  family's reader passes its own kind (`CLAUSE_KIND`, `AGREEMENT_KIND`,
 *  `PROCESS_DESIGN_KIND`). */
export function getKeyRegistry(): `0x${string}` | null {
    return validAddressOrNull(REGISTRY_CONTRACTS.keyRegistry);
}

/** The MembersRegistry address if it's a well-formed address, else null. */
export function getMembersRegistry(): `0x${string}` | null {
    return validAddressOrNull(REGISTRY_CONTRACTS.membersRegistry);
}

/** The variables the build's own deployment record lacks for the Core, the list of
 *  keys and the members registry. Empty on a page that shows a published deployment record, or names an
 *  unlisted deployment: neither reads the build's variables. */
export function getMissingContractEnv(): string[] {
    return pageDeployment.kind === "build" ? missingBuildRecordVariables() : [];
}
