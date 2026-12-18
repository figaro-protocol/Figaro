// A sent transaction's receipt, or an error when it reverted. viem's
// waitForTransactionReceipt returns the receipt of a reverted transaction as it
// returns any other, so a script that only waits reports a failure as done.
// scripts/test-mined.mjs holds it.

/** The receipt of `hash` once mined; throws, naming `what`, when the transaction reverted.
 *  `options` go to waitForTransactionReceipt as they are (a timeout, for a slow node). */
export async function mined(publicClient, hash, what, options = {}) {
    const receipt = await publicClient.waitForTransactionReceipt({ ...options, hash });
    if (receipt.status !== "success") throw new Error(`${what} reverted: ${hash}`);
    return receipt;
}
