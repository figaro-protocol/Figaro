/**
 * @figaro-protocol/sdk — What became of a sent transaction
 *
 * A transaction that was mined did not thereby do what it was sent to do: it
 * can have reverted, and a wallet can have put another in its place, whose
 * receipt the wait then returns. The caller words its own failure.
 */

import type { Hex } from "./types.js";

/** The one method of a viem public client the wait needs. */
interface ReceiptClient {
    waitForTransactionReceipt(args: {
        hash: Hex;
        timeout?: number;
        onReplaced?: (replacement: { reason: string; transaction: { hash: Hex } }) => void;
    }): Promise<{ status: string }>;
}

/** `hash` is the transaction the chain holds. `succeeded` and `reverted`
 *  speak of the call that was sent, at the gas price it was mined at;
 *  `replaced` says a cancellation, or any other transaction, took its place. */
type MinedTransaction<Receipt> =
    | { outcome: "succeeded" | "reverted"; hash: Hex; receipt: Receipt }
    | { outcome: "replaced"; hash: Hex; reason: string };

/** Wait until the transaction `hash` is mined, and say what became of it. The
 *  same call at another gas price ("repriced") counts as the one sent.
 *  `options` go to the wait as they are (a timeout in milliseconds, for a slow node). */
export async function minedTransaction<C extends ReceiptClient>(
    client: C,
    hash: Hex,
    options: { timeout?: number } = {},
): Promise<MinedTransaction<Awaited<ReturnType<C["waitForTransactionReceipt"]>>>> {
    const replacements: { reason: string; hash: Hex }[] = [];
    const receipt = await client.waitForTransactionReceipt({
        ...options,
        hash,
        onReplaced: ({ reason, transaction }) => { replacements.push({ reason, hash: transaction.hash }); },
    }) as Awaited<ReturnType<C["waitForTransactionReceipt"]>>;
    const [replacement] = replacements;
    if (replacement && replacement.reason !== "repriced") return { outcome: "replaced", ...replacement };
    return { outcome: receipt.status === "success" ? "succeeded" : "reverted", hash: replacement?.hash ?? hash, receipt };
}
