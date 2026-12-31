/**
 * verifyTxSuccess — the ONE wait-and-verify for a broadcast write: waits for
 * the receipt and throws when the transaction reverted on-chain. Every
 * write path that must not silently continue past a revert (registrations,
 * publishes, withdrawals) verifies through here; a caller that only needs
 * to WAIT (no revert consequence) uses the client directly.
 */

export interface ReceiptClient {
    waitForTransactionReceipt(args: {
        hash: `0x${string}`;
        onReplaced?: (replacement: { reason: string; transaction: { hash: `0x${string}` } }) => void;
    }): Promise<{ status: string }>;
}

/** Wait for `hash`'s receipt; throw `consequence` (with the tx hash) when it
 *  reverted. A wallet may put another transaction in its place, and the
 *  receipt is then that one's: the same call at another gas price counts, a
 *  cancellation or any other transaction does not. Returns the receipt so
 *  callers can read block/log data. */
export async function verifyTxSuccess<C extends ReceiptClient>(
    client: C,
    hash: `0x${string}`,
    consequence: string,
): Promise<Awaited<ReturnType<C["waitForTransactionReceipt"]>>> {
    const replacements: { reason: string; by: `0x${string}` }[] = [];
    const receipt = await client.waitForTransactionReceipt({
        hash,
        onReplaced: ({ reason, transaction }) => { replacements.push({ reason, by: transaction.hash }); },
    });
    const [replaced] = replacements;
    if (replaced && replaced.reason !== "repriced") {
        throw new Error(`Transaction was not mined: the wallet put another in its place (${replaced.reason}: tx ${hash} by ${replaced.by}). ${consequence}`);
    }
    if (receipt.status !== "success") {
        throw new Error(`Transaction reverted on-chain (tx ${hash}). ${consequence}`);
    }
    return receipt as Awaited<ReturnType<C["waitForTransactionReceipt"]>>;
}
