/**
 * The one made-up commitment the unit tests read: a root order of one unit
 * between two made-up parties, in a made-up token. A test names what it looks
 * at in `over` (the payment, the running total, the salt, the process).
 */
import type { Commitment } from "@figaro-protocol/sdk";

export function madeUpCommitment(over: Partial<Commitment> = {}): Commitment {
    return {
        processId: `0x${"00".repeat(32)}`,
        buyer: "0x1111111111111111111111111111111111111111",
        seller: "0x2222222222222222222222222222222222222222",
        token: "0x3333333333333333333333333333333333333333",
        payment: 1n,
        runningTotal: 1n,
        checkoutHash: `0x${"ab".repeat(32)}`,
        salt: 1n,
        commitDeadline: 1_900_000_000n,
        ...over,
    };
}
