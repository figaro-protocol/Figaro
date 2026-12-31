/**
 * The one set of made-up parties, contracts and identifiers the unit tests
 * name: a buyer, two sellers, a token, a designer, a payout's recipient, the
 * Core, its batch verifier and the attestation coordinator, one process and
 * its root order, and the local chain. Constants only: importing it registers no stand-in, so any test and
 * any support module may import it, above or below a `vi.mock`.
 *
 * No key signs for these addresses. A test whose signature must recover takes
 * an Anvil account instead (`MEMBER_ACCOUNTS`, tests/support/signedSealingKey.ts).
 */
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import type { Agreement } from "@figaro-protocol/sdk";

type Hex = `0x${string}`;

export const BUYER = "0x00000000000000000000000000000000000000b1" as const;
export const SELLER = "0x00000000000000000000000000000000000000a1" as const;
export const SELLER_2 = "0x00000000000000000000000000000000000000a2" as const;
/** A wallet that is no party of the order. */
export const STRANGER = "0x00000000000000000000000000000000000000e7" as const;
export const TOKEN = "0x00000000000000000000000000000000000000c1" as const;
/** Two more tokens, where a test names a pair. */
export const TOKEN_A = "0x1111111111111111111111111111111111111111" as const;
export const TOKEN_B = "0x2222222222222222222222222222222222222222" as const;
/** A token's address in checksum case, as a design's clause pins one. */
export const PINNED_TOKEN = "0x6Bb43E3C52dd24CEeD652B9069A97cc9E21c99EB" as const;
/** The registrant of a process design. */
export const DESIGNER = "0x00000000000000000000000000000000000000d1" as const;
/** Who a routed payout is sent to. */
export const RECIPIENT = "0x0000000000000000000000000000000000005e11" as const;

/** The connected wallet of a test that names neither side of an order:
 *  Anvil's account 1, in lower case as a link or a store key carries it. */
export const WALLET = ANVIL_ACCOUNTS[1].toLowerCase() as Hex;

export const CORE = "0x1111111111111111111111111111111111111111" as const;
export const VERIFIER = "0x2222222222222222222222222222222222222222" as const;
/** A batch verifier the deployment replaced with `VERIFIER`. */
export const RETIRED_VERIFIER = "0x2222222222222222222222222222222222222201" as const;
export const COORDINATOR = "0x3333333333333333333333333333333333333333" as const;

/** An order's `checkoutHash`, where nothing recomputes it. */
export const CHECKOUT = "0x00000000000000000000000000000000000000000000000000000000000000a1" as const;

/** The two hashes an agreement's provenance leaf holds. */
export const COMPOSITION = `0x${"9a".repeat(32)}` as Hex;
export const AGREEMENT_HASH = `0x${"8b".repeat(32)}` as Hex;

export const PROCESS = `0x${"ba".repeat(32)}` as Hex;
export const ORDER = `0x${"0b".repeat(32)}` as Hex;

/** The local chain's id, and the public client of a test that reads nothing through it. */
export const CHAIN_ID = 31337;
export const CLIENT = { chain: { id: CHAIN_ID } };

/** An agreement of two public clauses, each a note. */
export const TWO_NOTE_AGREEMENT: Agreement = {
    version: "a1", buyer: BUYER, seller: SELLER,
    clauses: [
        { clause: `0x${"0a".repeat(32)}`, data: { note: "a" } },
        { clause: `0x${"0b".repeat(32)}`, data: { note: "b" } },
    ],
};

/** An endpoint and a Core outside the site's deployment, as a link may name them. */
export const OUTSIDE_RPC = "https://rpc.outside.example";
export const OUTSIDE_CORE = "0x00000000000000000000000000000000000ffe01";
