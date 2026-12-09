/**
 * holderStorage — the part of a browser-storage key that names whose entry it
 * is: the wallet connected, on the chain the page shows.
 *
 * A browser can hold several wallets, and every one of them reads the same
 * storage. A datum that is one wallet's own (a private witness it keeps, a
 * device capture it made, the address of an agreement it took part in) sits
 * under a key that starts with its store's name, the chain and the wallet in
 * lowercase, so a read made for another wallet or another chain never finds
 * it. An entry written under a key that names no holder is read as no one's.
 *
 * Every store that keeps a wallet's own data builds its keys here
 * (`holderPrefix`), and reads and writes nothing for a holder this module does
 * not accept (`usableHolder`).
 */
import { isAddressHex } from "@figaro-protocol/sdk";
import { listStorageKeys, removeStorage } from "@/lib/shared/storage";

/** Whose entries a read or a write touches: the wallet connected, on the
 *  chain the page shows. Null or undefined where no wallet is connected:
 *  nothing is read then, and nothing is kept. */
export interface WitnessHolder {
    address: string;
    chainId: number;
}

/** A holder with a usable address and chain id; null otherwise. */
export function usableHolder(holder: WitnessHolder | null | undefined): WitnessHolder | null {
    if (!holder || !isAddressHex(holder.address)) return null;
    return Number.isSafeInteger(holder.chainId) && holder.chainId > 0 ? holder : null;
}

/** The holder's part of a storage key in `store`: the store's name, the
 *  chain, the wallet in lowercase, and a closing separator. */
export function holderPrefix(store: string, holder: WitnessHolder): string {
    return [store, holder.chainId, holder.address.toLowerCase(), ""].join(":");
}

/** Remove every entry the holder keeps in `store` in this browser. Returns how
 *  many entries it deletes; none where the holder is not usable. */
export function forgetHolderEntries(store: string, holder: WitnessHolder | null | undefined): number {
    const owner = usableHolder(holder);
    if (!owner) return 0;
    const keys = listStorageKeys(holderPrefix(store, owner));
    for (const key of keys) removeStorage(key);
    return keys.length;
}
