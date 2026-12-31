import type { PrivateKeyAccount } from "viem/accounts";
import { COMMITMENT_TYPES, buildDomain, buildOrderAgreement, computeCheckoutHash, type Agreement, type Commitment, type Hex } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { keyOf } from "../lib/primeClauseSpecs";
import { madeUpCommitment } from "./madeUpCommitment";
import { CHAIN_ID, TOKEN } from "./parties";
import type { Listing } from "@/lib/registries/memberListing";

/** A signature stand-in that is not the wallet's (`WALLET_SIGNATURE`,
 *  ./wagmiMock), so a test tells the two parties' signatures apart. */
export const OTHER_SIGNATURE: Hex = `0x${"22".repeat(65)}`;
/** The stand-in for a seller's signature beside the buyer's `OTHER_SIGNATURE`, or for a race winner's. */
export const SELLER_SIGNATURE: Hex = `0x${"33".repeat(65)}`;
/** The token of the orders below, unless a test names another. */
export const ORDER_TOKEN: Hex = `0x${"ab".repeat(20)}`;

/** The EIP-712 signature `account` makes over `commitment` under the domain
 *  of `contract` (the Core, or a batch verifier) on `chainId`: a real one,
 *  which recovers to the account. */
export function signCommitment(
    account: Pick<PrivateKeyAccount, "signTypedData">,
    commitment: Commitment,
    contract: Hex,
    chainId: number = CHAIN_ID,
): Promise<Hex> {
    return account.signTypedData({
        domain: buildDomain(chainId, contract), types: COMMITMENT_TYPES, primaryType: "Commitment", message: commitment,
    });
}

/**
 * A commerce order of one item between `buyer` and `seller`: the agreement,
 * and the commitment whose checkout hash it merkles into, so the sign gate
 * passes it. The item's price is the commitment's payment (1000 base units
 * unless `over` names one), and `over` replaces any other member of the
 * commitment. `terms.clauses` are composed beside the commerce clause, and
 * `terms.agreement` reshapes the built agreement before it is hashed (its
 * provenance, what it follows). Prime `figaro-commerce` first.
 */
export function oneItemOrder(
    buyer: Hex,
    seller: Hex,
    over: Partial<Commitment> = {},
    terms: { clauses?: Readonly<Record<Hex, Record<string, unknown>>>; agreement?: (built: Agreement) => Agreement } = {},
): { agreement: Agreement; commitment: Commitment } {
    const payment = over.payment ?? 1000n;
    const { agreement: built } = buildOrderAgreement(buyer, seller, {
        [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "item-1", name: "Item", quantity: 1, unitPrice: payment.toString() }] },
        ...terms.clauses,
    }, specSource());
    const agreement = terms.agreement ? terms.agreement(built) : built;
    const commitment = madeUpCommitment({
        buyer, seller, token: ORDER_TOKEN,
        payment, runningTotal: payment,
        checkoutHash: computeCheckoutHash(agreement),
        commitDeadline: 9_999_999_999n,
        ...over,
    });
    return { agreement, commitment };
}

/** A direct order of one item at 1000 base units from `seller` to `buyer`,
 *  carrying a stand-in for each signature named; `over` replaces any member
 *  of the commitment. Prime `figaro-commerce` first. */
export function signedOrder(
    buyer: Hex,
    seller: Hex,
    signatures: { buyer?: boolean; seller?: boolean },
    runningTotal = 1000n,
    over: Partial<Commitment> = {},
): CommitmentPayload {
    const order = oneItemOrder(buyer, seller, { runningTotal });
    return {
        commitment: { ...order.commitment, ...over }, agreement: order.agreement,
        ...(signatures.buyer ? { buyerSig: OTHER_SIGNATURE } : {}),
        ...(signatures.seller ? { sellerSig: SELLER_SIGNATURE } : {}),
    };
}

/**
 * An order the buyer alone has signed, of 25 units of a 6-decimal token,
 * whose agreement carries one text a test can look for on a page that must
 * not show it: `AGREEMENT-TEXT-MARKER`. It is read, never verified: the
 * agreement is no real one and the signature no real signature. `over`
 * replaces any member of the commitment.
 */
export function markedOrder(parties: { processId: Hex; buyer: string; seller: string }, over: Partial<Commitment> = {}): CommitmentPayload {
    return {
        commitment: madeUpCommitment({
            ...(parties as Pick<Commitment, "processId" | "buyer" | "seller">),
            token: TOKEN,
            payment: 25_000_000n,
            runningTotal: 25_000_000n,
            checkoutHash: `0x${"22".repeat(32)}`,
            salt: 7n,
            commitDeadline: 1_893_456_000n,
            ...over,
        }),
        agreement: { clauses: [{ id: "figaro-delivery", fields: { note: "AGREEMENT-TEXT-MARKER" } }] },
        buyerSig: "0xabcdef",
    } as unknown as CommitmentPayload;
}

/** The listings that name the two parties of `payload`: "Buyer B1" and "Seller A1". */
export const listingsOf = (payload: CommitmentPayload) => [
    { address: payload.commitment.buyer, name: "Buyer B1" },
    { address: payload.commitment.seller, name: "Seller A1" },
] as unknown as ReadonlyArray<Listing>;
