/**
 * contractSetting — a contract the party names for one role of the
 * composition layer, kept in this browser, one address per chain.
 *
 * Each role has its own storage key and its own module that says what the
 * address is trusted for (`payoutRoutingSetting.ts`, `swapCoordinatorSetting.ts`).
 * Never pinned, never published: device configuration, like the reader's own
 * endpoints (`lib/shared/userEndpoints.ts`).
 */
import { getAddress, type PublicClient } from "viem";
import { readJsonStorage, writeJsonStorage } from "@/lib/shared/storage";
import { activeChain } from "@/lib/shared/chains";
import { isEmptyHex, isValidAddress } from "@/lib/shared/evm";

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

/** A check of an address a party would name that refused it, with the reason
 *  the page shows. */
export interface ContractCheckRefusal {
    status: "refused";
    reason: string;
}

/** The first step of every check of an address a party would name for a
 *  role: the text is an address, and the chain `publicClient` reads holds
 *  code there. Answers the checksummed address, or a refusal with its reason.
 *  Code proves only that a contract is there; each role's own check reads
 *  what the contract answers. */
export async function checkContractCode(
    publicClient: Pick<PublicClient, "getCode">,
    address: string,
): Promise<{ status: "code"; address: `0x${string}` } | ContractCheckRefusal> {
    const trimmed = address.trim();
    if (!isValidAddress(trimmed)) return { status: "refused", reason: `Not an address: ${trimmed || "(empty)"}.` };
    const checksummed = getAddress(trimmed);
    let code: `0x${string}` | undefined;
    try {
        code = await publicClient.getCode({ address: checksummed });
    } catch {
        return { status: "refused", reason: "The chain could not be read for this address's code. Try again." };
    }
    if (isEmptyHex(code)) return { status: "refused", reason: "No contract code is at this address on the connected chain." };
    return { status: "code", address: checksummed };
}
