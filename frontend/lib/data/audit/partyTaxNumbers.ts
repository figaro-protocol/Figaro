/**
 * The tax number an invoice names for each party of an order.
 *
 * A member states its tax number in its profile (`MemberProfileMetadata.taxNumber`):
 * it stays the same over the member's trades, so it is a fact of the member and
 * no clause carries it. An invoice reads the profile IN FORCE WHEN THE ORDER
 * WAS COMMITTED: the last profile the registry held for the member at or
 * before the commit's block. A member that edits its profile later does not
 * change an invoice already issued.
 *
 * A profile that cannot be read is named in `missing`; it is never shown as a
 * party with no tax number.
 */
import type { Unread } from "@figaro-protocol/sdk/derive";
import type { TaxNumberOf } from "@/lib/data/audit/documentProjection";
import { hexEqual } from "@/lib/shared/evm";

/** One `MemberRegistered` row, a registration or a profile update, as the
 *  registry's indexer gives it. */
export interface ProfileRow {
    member: string;
    metadataURI: string;
    blockNumber?: number | bigint;
    logIndex?: number;
}

/** The fields of an order this module reads. */
interface PartyOrder {
    orderHash: string;
    buyer: string;
    seller: string;
    blockNumber?: number;
}

/** The URI of the profile the registry held for `member` at `atBlock`: its
 *  last row at or before that block, or null when it had none yet. */
export function profileUriInForce(rows: readonly ProfileRow[], member: string, atBlock: number): string | null {
    let found: ProfileRow | null = null;
    for (const row of rows) {
        if (!hexEqual(row.member, member) || row.blockNumber === undefined) continue;
        if (Number(row.blockNumber) > atBlock) continue;
        const later = found === null
            || Number(row.blockNumber) > Number(found.blockNumber)
            || (Number(row.blockNumber) === Number(found.blockNumber) && (row.logIndex ?? 0) >= (found.logIndex ?? 0));
        if (later) found = row;
    }
    return found?.metadataURI ?? null;
}

const key = (orderHash: string, party: "buyer" | "seller") => `${orderHash.toLowerCase()}:${party}`;

/**
 * The tax number of each party of each order, from the profile in force at
 * the order's commit. `fetchProfile` reads one profile document by URI: null
 * for a document that is no profile, a rejection for one no gateway served.
 */
export async function readPartyTaxNumbers(
    orders: readonly PartyOrder[],
    rows: readonly ProfileRow[],
    fetchProfile: (uri: string) => Promise<{ taxNumber?: string } | null>,
    missing: Unread[],
): Promise<TaxNumberOf> {
    const found = new Map<string, string>();
    for (const order of orders) {
        for (const party of ["seller", "buyer"] as const) {
            const member = order[party];
            const part = `Tax number of the ${party} of order ${order.orderHash}`;
            if (order.blockNumber === undefined) {
                missing.push({ part, orderHash: order.orderHash, reason: "the order's commit block was not read, so the profile in force then cannot be told; the invoice names no tax number for it" });
                continue;
            }
            const uri = profileUriInForce(rows, member, order.blockNumber);
            if (!uri) continue;
            try {
                const profile = await fetchProfile(uri);
                if (!profile) {
                    missing.push({ part, orderHash: order.orderHash, reason: `the profile ${uri}, in force when the order was committed, is not a document this reader accepts` });
                } else if (profile.taxNumber) {
                    found.set(key(order.orderHash, party), profile.taxNumber);
                }
            } catch {
                missing.push({ part, orderHash: order.orderHash, reason: `the read of the profile ${uri}, in force when the order was committed, failed; the member may state a tax number` });
            }
        }
    }
    return (order, party) => found.get(key(order.orderHash, party));
}
