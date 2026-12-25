/**
 * The commitments the SDK's unit tests read where no test depends on what a
 * commitment says: none is signed and none is on a chain. A test names what
 * it looks at in `over`.
 *
 * A test that pins a hash reads a frozen vector, never one of these.
 */
import type { Commitment } from "../src/types.js";
import { word } from "./hex.js";
import { BUYER, SELLER, TOKEN } from "./parties.js";

type Address = `0x${string}`;
type Hex = `0x${string}`;

/** A root order of one unit between the tests' buyer and seller, in their token. */
export function madeUpCommitment(over: Partial<Commitment> = {}): Commitment {
    return {
        processId: word(0),
        buyer: BUYER,
        seller: SELLER,
        token: TOKEN,
        payment: 1n,
        runningTotal: 1n,
        checkoutHash: word(0),
        salt: 0n,
        commitDeadline: 0n,
        ...over,
    };
}

/** A frozen vector's commitment, each amount and number read from its decimal text. */
export function commitmentOfVector(raw: Record<string, string>): Commitment {
    return {
        processId: raw.processId as Hex, buyer: raw.buyer as Address, seller: raw.seller as Address, token: raw.token as Address,
        payment: BigInt(raw.payment!), runningTotal: BigInt(raw.runningTotal!), checkoutHash: raw.checkoutHash as Hex,
        salt: BigInt(raw.salt!), commitDeadline: BigInt(raw.commitDeadline!),
    };
}

/** The order the relay's wire tests send: each amount differs from the
 *  others, so a field written in another's place is seen. */
export const RELAY_COMMITMENT: Commitment = {
    processId: word(0),
    buyer: "0x0000000000000000000000000000000000000001",
    seller: "0x0000000000000000000000000000000000000002",
    token: "0x0000000000000000000000000000000000000003",
    payment: 100n,
    runningTotal: 100n,
    checkoutHash: `0x${"11".repeat(32)}`,
    salt: 42n,
    commitDeadline: 9999n,
};

/** 65 bytes in a signature's shape (r, s, v = 27) that no key made. */
export const MADE_UP_SIG = `0x${"ab".repeat(32)}${"cd".repeat(32)}1b` as const;

/** An address of one repeated byte, in lowercase as a decoder returns it. */
export const addr = (byte: string) => `0x${byte.repeat(20)}` as Address;

/** What the order-fee tests send: a root order, the two accounts the fee's
 *  shares name beside the founder, and a signature's bytes. The addresses are
 *  lowercase, so decoded calldata compares equal to them. */
export const FEE_ORDER: Commitment = {
    processId: word(0),
    buyer: addr("b1"),
    seller: addr("51"),
    token: addr("70"),
    payment: 100n,
    runningTotal: 100n,
    checkoutHash: `0x${"cc".repeat(32)}`,
    salt: 7n,
    commitDeadline: 1_900_000_000n,
};
export const FEE_DESIGNER = addr("d1");
export const FEE_DAO = addr("da");
export const FEE_SIG = `0x${"ab".repeat(65)}` as Hex;
