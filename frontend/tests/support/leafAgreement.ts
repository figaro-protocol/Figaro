/**
 * An agreement for the readers of an order's edges: two parties, the clauses
 * a test names (none by default) and, where `follows` is given, a topology
 * leaf. `follows` is taken as it comes, so a test can hand a leaf no signer
 * would write (a blank link, a value that is no list).
 *
 *     import { leafAgreement } from "../support/leafAgreement";
 *     const sub = leafAgreement({ buyer, seller }, [ROOT]);
 */
import type { Agreement } from "@figaro-protocol/sdk";

export function leafAgreement(
    parties: { buyer: `0x${string}`; seller: `0x${string}` },
    follows?: unknown,
    clauses: Agreement["clauses"] = [],
): Agreement {
    return { version: "a1", buyer: parties.buyer, seller: parties.seller, clauses, ...(follows === undefined ? {} : { follows }) } as Agreement;
}
