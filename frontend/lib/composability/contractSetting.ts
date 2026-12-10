/**
 * contractSetting — a contract the party names for one role of the
 * composition layer, kept in this browser, one address per chain.
 *
 * Each role has its own storage key and its own module that says what the
 * address is trusted for (`payoutRoutingSetting.ts`, `swapCoordinatorSetting.ts`).
 * Never pinned, never published: device configuration, like the reader's own
 * endpoints (`lib/shared/userEndpoints.ts`).
 */
import { readJsonStorage, writeJsonStorage } from "@/lib/shared/storage";
import { activeChain } from "@/lib/shared/chains";
import { isValidAddress } from "@/lib/shared/evm";

type Stored = Record<string, unknown>;

export interface ContractSetting {
    /** The contract this browser names for `chainId` (the page's chain by
     *  default), or null when none is set or the stored value is not an
     *  address. */
    read(chainId?: number): `0x${string}` | null;
    /** Name `address` for `chainId` (the page's chain by default); null
     *  clears it. Every other chain's entry is kept. Returns false when the
     *  value is not an address or storage refuses the write. */
    write(address: string | null, chainId?: number): boolean;
}

/** The setting kept under `storageKey`. */
export function contractSetting(storageKey: string): ContractSetting {
    return {
        read(chainId = activeChain.id) {
            const value = readJsonStorage<Stored>(storageKey, {})[String(chainId)];
            return typeof value === "string" && isValidAddress(value) ? (value as `0x${string}`) : null;
        },
        write(address, chainId = activeChain.id) {
            const next: Record<string, string> = {};
            for (const [id, value] of Object.entries(readJsonStorage<Stored>(storageKey, {}))) {
                if (id !== String(chainId) && typeof value === "string" && isValidAddress(value)) next[id] = value;
            }
            if (address !== null) {
                const trimmed = address.trim();
                if (!isValidAddress(trimmed)) return false;
                next[String(chainId)] = trimmed;
            }
            return writeJsonStorage(storageKey, next);
        },
    };
}
