// A sent transaction's receipt, or an error when the call it carried did not
// run: the transaction reverted, or a wallet put another in its place. viem's
// waitForTransactionReceipt returns a receipt in both cases as it returns any
// other, so a script that only waits reports a failure as done. The SDK's
// `minedTransaction` judges what became of it; this file words the failure.
// scripts/test-mined.mjs holds it.

import { minedTransaction } from "../sdk/dist/minedTransaction.js";

/** The receipt of `hash` once mined; throws, naming `what`, when the transaction
 *  reverted or was replaced. `options` go to waitForTransactionReceipt as they
 *  are (a timeout, for a slow node). */
export async function mined(publicClient, hash, what, options = {}) {
    const sent = await minedTransaction(publicClient, hash, options);
    if (sent.outcome === "replaced") throw new Error(`${what} was replaced (${sent.reason}) by ${sent.hash}: ${hash}`);
    if (sent.outcome === "reverted") throw new Error(`${what} reverted: ${sent.hash}`);
    return sent.receipt;
}
