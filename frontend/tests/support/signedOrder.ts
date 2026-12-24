import type { PrivateKeyAccount } from "viem/accounts";
import { COMMITMENT_TYPES, buildDomain, buildOrderAgreement, computeCheckoutHash, type Commitment, type Hex } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { keyOf } from "../lib/primeClauseSpecs";
import { madeUpCommitment } from "./madeUpCommitment";
import { CHAIN_ID, TOKEN } from "./parties";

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
    const { agreement } = buildOrderAgreement(buyer, seller, {
        [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "item-1", name: "Item", quantity: 1, unitPrice: "1000" }] },
    }, specSource());
    const commitment = madeUpCommitment({
        buyer, seller, token: `0x${"ab".repeat(20)}`,
        payment: 1000n, runningTotal,
        checkoutHash: computeCheckoutHash(agreement),
        commitDeadline: 9_999_999_999n,
        ...over,
    });
    return {
        commitment, agreement,
        ...(signatures.buyer ? { buyerSig: `0x${"22".repeat(65)}` as Hex } : {}),
        ...(signatures.seller ? { sellerSig: `0x${"33".repeat(65)}` as Hex } : {}),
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
