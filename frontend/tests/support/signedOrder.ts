import { buildOrderAgreement, computeCheckoutHash, type Commitment, type Hex } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { keyOf } from "../lib/primeClauseSpecs";

/** A direct order of one item at 1000 base units from `seller` to `buyer`,
 *  carrying a stand-in for each signature named. Prime `figaro-commerce` first. */
export function signedOrder(
    buyer: Hex,
    seller: Hex,
    signatures: { buyer?: boolean; seller?: boolean },
    runningTotal = 1000n,
): CommitmentPayload {
    const { agreement } = buildOrderAgreement(buyer, seller, {
        [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "item-1", name: "Item", quantity: 1, unitPrice: "1000" }] },
    }, specSource());
    const commitment: Commitment = {
        processId: `0x${"00".repeat(32)}`, buyer, seller, token: `0x${"ab".repeat(20)}`,
        payment: 1000n, runningTotal,
        checkoutHash: computeCheckoutHash(agreement),
        salt: 1n, commitDeadline: 9_999_999_999n,
    };
    return {
        commitment, agreement,
        ...(signatures.buyer ? { buyerSig: `0x${"22".repeat(65)}` as Hex } : {}),
        ...(signatures.seller ? { sellerSig: `0x${"33".repeat(65)}` as Hex } : {}),
    };
}
