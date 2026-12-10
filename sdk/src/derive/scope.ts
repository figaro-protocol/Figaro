/**
 * @figaro-protocol/sdk/derive — What backs a result, and what it could not read
 *
 * A truth boundary (`truth.ts`) names the kind of guarantee behind a result.
 * It does not name where the result was read. `ReadScope` does: the chain,
 * the endpoint the reader chose, the block range and the contracts whose
 * logs were read, with the endpoints' agreement on that range where the
 * reader checked it. `Unread` names each part a result lacks and the reason.
 * A stranger who reads the same range from its own endpoint recomputes the
 * same result and the same list of unread parts.
 */

import type { Address, Hex } from "../types.js";
import type { EndpointLogAgreementReport } from "../logAgreement.js";

/** Where a result was read: the chain, the endpoint, the inclusive block
 *  range and the contracts whose logs were read over it. `agreement` is the
 *  report of the endpoints' agreement on that range (`fetchEndpointLogAgreement`),
 *  absent where the reader checked no second endpoint. */
export interface ReadScope {
    chainId: number;
    /** The reader's own name for the endpoint it read: a URL or a label. */
    endpoint: string;
    fromBlock: bigint;
    toBlock: bigint;
    /** Every contract whose logs the result folds, both order emitters among them. */
    contracts: readonly Address[];
    agreement?: EndpointLogAgreementReport;
}

/** A part a result lacks, and why. An entry states what is missing and the
 *  reason the reader gave; nothing stands in for it in the result. */
export interface Unread {
    /** What is missing, in the result's own nouns. */
    part: string;
    /** The order the part belongs to, when it belongs to one. */
    orderHash?: Hex;
    /** Why the result lacks it. */
    reason: string;
}
