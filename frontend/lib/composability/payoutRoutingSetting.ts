/**
 * payoutRoutingSetting — the payout-routing contract a seller trusts, kept in
 * this browser, one address per chain (`contractSetting.ts`).
 *
 * Nothing on the chain says whether a contract that splits a payment is
 * honest, so the address is the seller's own statement of trust: it types it,
 * and the panel shows it in full before any approval. The deployment record
 * names no such contract, and the app supplies no default: with none set, the
 * panel offers this setting and routes nothing.
 */
import { contractSetting } from "@/lib/composability/contractSetting";

const setting = contractSetting("figaro.payout-routing-contract");

/** The payout-routing contract this browser names for `chainId` (the page's
 *  chain by default), or null when none is set or the stored value is not an
 *  address. */
export function readPayoutRoutingContract(chainId?: number): `0x${string}` | null {
    return setting.read(chainId);
}

/** Name `address` as `chainId`'s payout-routing contract (the page's chain by
 *  default); null clears it. Every other chain's entry is kept. Returns false
 *  when the value is not an address or storage refuses the write. */
export function writePayoutRoutingContract(address: string | null, chainId?: number): boolean {
    return setting.write(address, chainId);
}
