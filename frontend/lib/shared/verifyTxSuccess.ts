/**
 * verifyTxSuccess — the ONE wait-and-verify for a broadcast write: waits for
 * the receipt and throws when the transaction reverted on-chain. Every
 * write path that must not silently continue past a revert (registrations,
 * publishes, withdrawals) verifies through here; a caller that only needs
 * to WAIT (no revert consequence) uses the client directly.
 */

import { minedTransaction } from "@figaro-protocol/sdk";

export type ReceiptClient = Parameters<typeof minedTransaction>[0];

/** Wait for `hash`'s receipt; throw `consequence` (with the tx hash) when it
 *  reverted, or when the wallet put another transaction in its place (what
 *  counts as the one sent is the SDK's `minedTransaction`). Returns the
 *  receipt so callers can read block/log data. */
export async function verifyTxSuccess<C extends ReceiptClient>(
    client: C,
    hash: `0x${string}`,
    consequence: string,
): Promise<Awaited<ReturnType<C["waitForTransactionReceipt"]>>> {
    const mined = await minedTransaction(client, hash);
    if (mined.outcome === "replaced") {
        throw new Error(`Transaction was not mined: the wallet put another in its place (${mined.reason}: tx ${hash} by ${mined.hash}). ${consequence}`);
    }
    if (mined.outcome === "reverted") {
        throw new Error(`Transaction reverted on-chain (tx ${hash}). ${consequence}`);
    }
    return mined.receipt;
}
