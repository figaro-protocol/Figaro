// The registries' contracts, side by side: the list of keys (`KeyRegistry`: one
// deployment holding clauses, agreements and process designs, each entry under
// its kind) and MembersRegistry. Addresses are the page's deployment's
// (`lib/shared/chains.ts`, `pageRecord`); ABIs and the kinds are re-exported
// from the canonical SDK (@figaro-protocol/sdk).

import { recordAddress, validAddressOrNull } from "@/lib/shared/evm";
import { pageDeployment, pageRecord } from "@/lib/shared/chains";
import { missingRegistryVariables } from "@/lib/shared/deploymentRecords";

export {
    KEY_REGISTRY_ABI,
    MEMBERS_REGISTRY_ABI,
    CLAUSE_KIND,
    AGREEMENT_KIND,
    PROCESS_DESIGN_KIND,
} from "@figaro-protocol/sdk";

export interface RegistryContracts {
    /** KeyRegistry: the one list of keys, every kind's entries. */
    keyRegistry: `0x${string}`;
    /** MembersRegistry. */
    membersRegistry: `0x${string}`;
}

const record = pageRecord();

export const REGISTRY_CONTRACTS: RegistryContracts = {
    keyRegistry: recordAddress(record?.keyRegistry),
    membersRegistry: recordAddress(record?.membersRegistry),
};

/** The list of keys' address if it's a well-formed address, else null. Each
 *  family's reader passes its own kind (`CLAUSE_KIND`, `AGREEMENT_KIND`,
 *  `PROCESS_DESIGN_KIND`). */
export function getKeyRegistry(): `0x${string}` | null {
    return validAddressOrNull(REGISTRY_CONTRACTS.keyRegistry);
}

/** What a write to the list of keys is refused with where `getKeyRegistry`
 *  answers null. */
export const KEY_REGISTRY_UNSET = "The list of keys' address is not configured (NEXT_PUBLIC_KEY_REGISTRY).";

/** The MembersRegistry address if it's a well-formed address, else null. */
export function getMembersRegistry(): `0x${string}` | null {
    return validAddressOrNull(REGISTRY_CONTRACTS.membersRegistry);
}

/** The variables the build's own deployment record lacks for the list of keys
 *  and the members registry. Empty on a page that shows a published deployment
 *  record, or names an unlisted deployment: neither reads the build's variables. */
export function getMissingRegistryEnv(): string[] {
    return pageDeployment.kind === "build" ? missingRegistryVariables() : [];
}
