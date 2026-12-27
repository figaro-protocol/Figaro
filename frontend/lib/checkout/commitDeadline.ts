/**
 * commitDeadline.ts — an order's deadline held against the chain's time.
 *
 * FigaroCore refuses a commitment whose deadline is before the block that
 * carries it (`DeadlineExpired`), so the site holds the deadline against the
 * chain's latest block, never the device clock, at two moments:
 *
 *   - before a commit act is offered, on every block while the order is on
 *     screen (`useCommitActReads`, `components/runtime/CommitAct.tsx`);
 *   - when the party confirms, before anything is asked of the wallet
 *     (`assertDeadlineStands`, called by the order flow's sign step and its
 *     commit step, `orderCommitmentFlow.ts`): a deadline that passed while
 *     the agreement preview stood open stops the act there, before a bond
 *     approval, a signature or a commit. The approvals sent outside a confirm
 *     call it too, before they leave: `/sign`'s "Authorize Payment", a won
 *     race's bond approval at checkout, and the Permit2 authorizations.
 *
 * Both say it in the same words, which stand here once.
 */
import { readChainTimestamp, type Commitment } from "@figaro-protocol/sdk";

/** The deadline has passed by the chain's time. */
export const DEADLINE_PASSED_TEXT = "Its deadline has passed on the chain, so this order can no longer be sent.";

/** The chain's time could not be read, so nothing is known of the deadline. */
export const CHAIN_TIME_UNREAD_TEXT = "The chain’s time could not be read, so it is not known whether the deadline has passed; nothing is offered until it is read.";

/** Whether `commitment`'s deadline is before `chainTime`, the time of the
 *  chain's latest block: the comparison FigaroCore makes against the block
 *  that carries the commit. */
export function deadlinePassed(commitment: Pick<Commitment, "commitDeadline">, chainTime: bigint): boolean {
    return chainTime > commitment.commitDeadline;
}

/** Reads the chain's latest block now and throws when `commitment`'s deadline
 *  has passed, or when the chain's time cannot be read (no client, or a read
 *  that fails). Nothing is asked of the wallet here. */
export async function assertDeadlineStands(
    client: Parameters<typeof readChainTimestamp>[0] | null | undefined,
    commitment: Pick<Commitment, "commitDeadline">,
): Promise<void> {
    let chainTime: bigint;
    try {
        if (!client) throw new Error("no chain connection");
        chainTime = await readChainTimestamp(client);
    } catch {
        throw new Error(CHAIN_TIME_UNREAD_TEXT);
    }
    if (deadlinePassed(commitment, chainTime)) throw new Error(DEADLINE_PASSED_TEXT);
}
