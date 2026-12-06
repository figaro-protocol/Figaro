/**
 * payoutRoutingSetting — the payout-routing contract a seller trusts, kept in
 * this browser, one address per chain.
 *
 * Nothing on the chain says whether a contract that splits a payment is
 * honest, so the address is the seller's own statement of trust: it types it,
 * and the panel shows it in full before any approval. The deployment record
 * names no such contract, and the app supplies no default: with none set, the
 * panel offers this setting and routes nothing.
 *
 * Never pinned, never published: device configuration, like the reader's own
 * endpoints (`lib/shared/userEndpoints.ts`), kept apart from them because it
 * belongs to the composition layer, not to how the page reads the chain.
 */
import { readJsonStorage, writeJsonStorage } from "@/lib/shared/storage";
import { activeChain } from "@/lib/shared/chains";
import { isValidAddress } from "@/lib/shared/evm";

const STORAGE_KEY = "figaro.payout-routing-contract";

type Stored = Record<string, unknown>;

/** The payout-routing contract this browser names for `chainId` (the page's
 *  chain by default), or null when none is set or the stored value is not an
 *  address. */
export function readPayoutRoutingContract(chainId: number = activeChain.id): `0x${string}` | null {
    const value = readJsonStorage<Stored>(STORAGE_KEY, {})[String(chainId)];
    return typeof value === "string" && isValidAddress(value) ? (value as `0x${string}`) : null;
}

/** Name `address` as `chainId`'s payout-routing contract (the page's chain by
 *  default); null clears it. Every other chain's entry is kept. Returns false
 *  when the value is not an address or storage refuses the write. */
export function writePayoutRoutingContract(address: string | null, chainId: number = activeChain.id): boolean {
    const next: Record<string, string> = {};
    for (const [id, value] of Object.entries(readJsonStorage<Stored>(STORAGE_KEY, {}))) {
        if (id !== String(chainId) && typeof value === "string" && isValidAddress(value)) next[id] = value;
    }
    if (address !== null) {
        const trimmed = address.trim();
        if (!isValidAddress(trimmed)) return false;
        next[String(chainId)] = trimmed;
    }
    return writeJsonStorage(STORAGE_KEY, next);
}
