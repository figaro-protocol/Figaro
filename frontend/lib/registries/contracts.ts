// The registries' contracts, side by side: the list of keys (`KeyRegistry`: one
// deployment holding clauses, agreements and process designs, each entry under
// its kind) and MembersRegistry. Addresses are the page's deployment's
// (`lib/shared/chains.ts`, `pageRecord`); ABIs and the kinds are re-exported
// from the canonical SDK (@figaro-protocol/sdk).

import { isValidAddress } from "@/lib/shared/evm";
import { pageRecord } from "@/lib/shared/chains";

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
const addressOf = (value: string | undefined) => (value || "") as `0x${string}`;

export const REGISTRY_CONTRACTS: RegistryContracts = {
    keyRegistry: addressOf(record?.keyRegistry),
    membersRegistry: addressOf(record?.membersRegistry),
};

/** The list of keys' address if it's a well-formed address, else null. Each
 *  family's reader passes its own kind (`CLAUSE_KIND`, `AGREEMENT_KIND`,
 *  `PROCESS_DESIGN_KIND`). */
export function getKeyRegistry(): `0x${string}` | null {
    const a = REGISTRY_CONTRACTS.keyRegistry;
    return isValidAddress(a) ? a : null;
}

/** The MembersRegistry address if it's a well-formed address, else null. */
export function getMembersRegistry(): `0x${string}` | null {
    const a = REGISTRY_CONTRACTS.membersRegistry;
    return isValidAddress(a) ? a : null;
}
