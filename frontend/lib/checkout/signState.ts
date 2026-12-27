/**
 * signState — the pure derivation behind the counter-sign surface: what the
 * payload's SIGNATURE ABSENCE means (a race draft, an RFQ quote request, a
 * draft in its public form that is answered unsigned, a candidate's answer),
 * which seat the connected wallet fills, and the bond that seat locks.
 * Everything here is derived from (payload, address) alone — never stored,
 * never React — so the sign page renders it and a test drives it directly.
 */
import { withholdsContent, type CommitmentPayload, type QuoteRequestTerms } from "@figaro-protocol/sdk/agent";
import { isNewProcessId } from "@figaro-protocol/sdk";
import { hexEqual } from "@/lib/shared/evm";
import { CONTRACTS } from "@/lib/core/contracts";
import { isE2EMockSession } from "@/lib/shared/e2e";
import { ownBond } from "@/lib/core/walletProcessQueries";

export interface SignState {
    isRoot: boolean;
    hasBuyerSig: boolean;
    hasSellerSig: boolean;
    /** No signatures at all = a race draft: counter-sign RETURNS to the
     *  buyer instead of broadcasting (derived from signature absence,
     *  never stored). */
    isDraft: boolean;
    /** A draft carrying quote-request terms is the RFQ leg — this wallet
     *  names its price under the buyer's ceiling instead of countersigning
     *  as-is. */
    quoteTerms: QuoteRequestTerms | undefined;
    isQuoteRequest: boolean;
    /** A draft or a quote request in its public form: a private clause is
     *  withheld, so this wallet cannot sign under the gate. It answers
     *  unsigned that it is available (`answerAndReturn`), at the drafted
     *  price or at its own figure under the ceiling; if it wins, the buyer
     *  sends the draft whole, and it counter-signs that. */
    isPublicForm: boolean;
    /** A candidate's unsigned answer (`available`): nothing on it is this
     *  wallet's to sign. */
    isAnswer: boolean;
    isBuyer: boolean;
    isSeller: boolean;
    needsMySignature: boolean;
    myBondLabel: string;
    /** The 2× bond THIS seat locks: null for a wallet that is neither party,
     *  which locks none (`ownBond`). */
    myBondAmount: bigint | null;
    /** This wallet is both the buyer and the seller and only the buyer has
     *  signed: this frontend cannot add the seller's signature
     *  (`awaitsOwnSellerSignature`). */
    awaitsOwnSellerSignature: boolean;
}

/**
 * The connected wallet is both the buyer and the seller of the order, the
 * buyer's signature is on it and the seller's is not. The Core admits such
 * an order and the SDK signs both sides of it. This frontend does not: its
 * accept takes the role by address, buyer first (`acceptOrder` in
 * `orderCommitmentFlow`), so it looks for the seller's signature it was
 * meant to add, and refuses. A page shows `OneWalletBothSidesNote` in place
 * of that act.
 */
export function awaitsOwnSellerSignature(
    payload: Pick<CommitmentPayload, "commitment" | "buyerSig" | "sellerSig"> | null | undefined,
    address: string | undefined,
): boolean {
    if (!payload) return false;
    return hexEqual(address, payload.commitment.buyer)
        && hexEqual(address, payload.commitment.seller)
        && !!payload.buyerSig
        && !payload.sellerSig;
}

export function deriveSignState(
    parsed: CommitmentPayload | null,
    address: string | undefined,
): SignState {
    const commitment = parsed?.commitment;
    const isRoot = isNewProcessId(commitment?.processId);
    const hasBuyerSig = !!parsed?.buyerSig;
    const hasSellerSig = !!parsed?.sellerSig;
    const isAnswer = parsed?.available === true;
    const isDraft = !!parsed && !hasBuyerSig && !hasSellerSig && !isAnswer;
    const quoteTerms = isDraft ? parsed?.quoteRequest : undefined;
    const isQuoteRequest = !!quoteTerms;
    const isPublicForm = isDraft && !!parsed && withholdsContent(parsed.agreement);

    const isBuyer = hexEqual(address, commitment?.buyer);
    const isSeller = hexEqual(address, commitment?.seller);
    const needsMySignature = !isAnswer && ((isBuyer && !hasBuyerSig) || (isSeller && !hasSellerSig));
    const myBondLabel = isBuyer ? "Your Buyer Bond (2x)" : isSeller ? "Your Seller Bond (2x)" : "Your Bond (2x)";

    // The buyer first, as the label beside this figure.
    const myBondAmount = commitment ? ownBond(address, commitment) : null;

    return {
        isRoot, hasBuyerSig, hasSellerSig, isDraft, quoteTerms, isQuoteRequest, isPublicForm, isAnswer,
        isBuyer, isSeller, needsMySignature, myBondLabel, myBondAmount,
        awaitsOwnSellerSignature: awaitsOwnSellerSignature(parsed, address),
    };
}

/**
 * The key the sign page reads a received order under: its channel order id
 * and its form. A race's winner receives the draft whole under the same order
 * id as the public form it answered, so the form tells the two apart: the
 * page skips a public form it already answered, and still reads the whole
 * draft that follows it.
 */
export function receivedOrderKey(orderId: string, payload: Pick<CommitmentPayload, "agreement">): string {
    // A payload with no clause list is read as whole: the parse refuses it.
    const withheld = Array.isArray(payload.agreement?.clauses) && withholdsContent(payload.agreement);
    return `${orderId.toLowerCase()}:${withheld ? "public" : "whole"}`;
}

/** Where the chain stands on one order, as `/orders` reads it: `committed`
 *  only when the chain read has answered and holds the order's commit;
 *  `unknown` while that read is in flight or has failed. A page that reads
 *  nothing from the chain (a mock session, or no Core named for the chain)
 *  holds every order uncommitted. */
export type ChainStanding = "uncommitted" | "committed" | "unknown";

/** Whether this page reads order commits from the chain (`chainStanding`). */
export const pageReadsChain = (): boolean => !isE2EMockSession() && !!CONTRACTS.core;

export function chainStanding(
    payload: CommitmentPayload,
    read: { readsChain: boolean; known: boolean; isUncommitted: (payload: CommitmentPayload) => boolean },
): ChainStanding {
    if (!read.readsChain || read.isUncommitted(payload)) return "uncommitted";
    return read.known ? "committed" : "unknown";
}

/** One received order's opening: still opening, opened and read, or failed. */
export type ReceivedOpening =
    | { status: "opening" }
    | { status: "opened"; payload: CommitmentPayload }
    | { status: "failed" };

/** A received order the sign page started to open, in arrival order. */
export interface ReceivedCandidate {
    key: string;
    json: string;
    opening: ReceivedOpening;
}

export type ReceivedChoice =
    /** A newer order is still opening, or the chain read of an opened one
     *  has not answered: nothing is chosen yet. */
    | { kind: "waiting" }
    /** The newest opened order the chain does not hold, and how many older
     *  orders are known to wait beside it. */
    | { kind: "chosen"; key: string; json: string; payload: CommitmentPayload; others: number }
    /** Every order failed to open and none opened. */
    | { kind: "failed" }
    /** Nothing to show: no order, or every opened one is committed. */
    | { kind: "none" };

/**
 * Which received order the sign page shows: the newest by arrival that opened
 * and that the chain does not hold (`chainStanding`). It is chosen once every
 * order newer than it has finished opening and been read against the chain,
 * so the choice never depends on which opening finished first; an older
 * order still opening cannot displace it. A failed opening is reported only
 * when no order opened.
 */
export function chooseReceivedOrder(
    candidates: readonly ReceivedCandidate[],
    standing: (payload: CommitmentPayload) => ChainStanding,
): ReceivedChoice {
    for (let i = candidates.length - 1; i >= 0; i--) {
        const { key, json, opening } = candidates[i]!;
        if (opening.status === "opening") return { kind: "waiting" };
        if (opening.status === "failed") continue;
        const own = standing(opening.payload);
        if (own === "unknown") return { kind: "waiting" };
        if (own === "committed") continue;
        const others = candidates
            .slice(0, i)
            .filter((c) => c.opening.status === "opened" && standing(c.opening.payload) === "uncommitted").length;
        return { kind: "chosen", key, json, payload: opening.payload, others };
    }
    if (candidates.length > 0 && candidates.every((c) => c.opening.status === "failed")) return { kind: "failed" };
    return { kind: "none" };
}
