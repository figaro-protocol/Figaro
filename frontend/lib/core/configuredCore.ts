import { CONTRACTS } from "@/lib/core/contracts";

/** FigaroCore's address, or the refusal where the deployment record names
 *  none. `consequence` ends the sentence with what cannot be done then. */
export function configuredCore(consequence = ""): `0x${string}` {
    if (!CONTRACTS.core) {
        throw new Error(`Core contract address is not configured${consequence}.`);
    }
    return CONTRACTS.core as `0x${string}`;
}
