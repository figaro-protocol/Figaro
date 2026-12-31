/**
 * batchVerifiers.ts — every batch verifier this page's deployment names.
 *
 * A `FigaroBatchVerifier` accepts proofs for one program key for good, so a
 * new proof program is a new verifier. The processes committed through the
 * earlier one stay there, with their bonds, until their buyers resolve them.
 * The deployment record keeps each verifier it replaced
 * (`retiredBatchVerifiers`, written by `scripts/deploy-sepolia.sh`'s
 * `VERIFIER_ONLY`), and the site reads and acts on all of them:
 *
 *   - a reader reads the live verifier and every replaced one;
 *   - an act on an order (a resolve, an attestation, a further order of its
 *     process) is signed for the verifier that holds the order, and sent to a
 *     relay that lands there;
 *   - a new process begins on the live verifier only.
 *
 * Each verifier derives its ids under its own EIP-712 domain, so an order's
 * hash names the one verifier that can hold it (`rowContract`,
 * `lib/core/signedCommitment.ts`).
 */
import { getBatchVerifier } from "@/lib/core/contracts";
import { pageRecord } from "@/lib/shared/chains";
import { hexEqual, isValidAddress } from "@/lib/shared/evm";

type Address = `0x${string}`;

/** The verifiers the deployment replaced, each a well-formed address, the
 *  live one left out. Empty when the record names none. */
export function getRetiredBatchVerifiers(): Address[] {
    const live = getBatchVerifier();
    const out: Address[] = [];
    for (const address of pageRecord()?.retiredBatchVerifiers ?? []) {
        if (!isValidAddress(address) || hexEqual(address, live ?? undefined)) continue;
        if (!out.some((kept) => hexEqual(kept, address))) out.push(address);
    }
    return out;
}

/** Every batch verifier of the deployment: the live one first, then those it
 *  replaced. Empty when the deployment names none. */
export function getBatchVerifiers(): Address[] {
    const live = getBatchVerifier();
    return [...(live ? [live] : []), ...getRetiredBatchVerifiers()];
}

/** Whether `address` is a verifier the deployment replaced. */
export function isRetiredBatchVerifier(address: string | null | undefined): boolean {
    return !!address && getRetiredBatchVerifiers().some((verifier) => hexEqual(verifier, address));
}

/** Whether `address` is a batch verifier of the deployment, live or replaced. */
export function isBatchVerifier(address: string | null | undefined): boolean {
    return !!address && getBatchVerifiers().some((verifier) => hexEqual(verifier, address));
}
