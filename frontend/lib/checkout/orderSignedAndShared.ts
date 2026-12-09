/**
 * orderSignedAndShared.ts — the order once the BUYER has signed it.
 *
 * A buyer signature makes the order FINAL, so this is the first point it may be
 * pinned to IPFS: the agreement's public form, its private clauses withheld.
 * The signed payload (commitment + signatures + the agreement, inline) goes to
 * the seller over the coordination channel in the form `prepareOrder` gives
 * (`lib/data/handoff/sealedOrders.ts`): sealed to the seller's published key,
 * and not sent at all to a seller that publishes none. The seller's /orders pending
 * view (orderPendingSellerSignature) surfaces it to counter-sign.
 *
 * The relay capability is a minimal STRUCTURAL type (CommitmentPayloadRelay),
 * satisfied by the handoff HandoffMessagingService at the call site — so
 * checkout stays decoupled from the handoff layer's concrete transport.
 */
import { publishAgreement } from "@/lib/data/agreementPublish";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import type { IpfsService } from "@/lib/shared/ipfsService";
import { sendOrder, type OrderCarrier, type SealingKeyReader } from "@/lib/data/handoff/sealedOrders";

interface WalletMessageSigner {
    signMessage(params: { message: string }): Promise<`0x${string}`>;
}

/** The transport capabilities this module needs — structural, so this module
 *  names no concrete transport. `HandoffMessagingService` (`lib/data/handoff/`) satisfies it. */
type CommitmentPayloadRelay = OrderCarrier<WalletMessageSigner | null>;

// The payload byte ceiling is the SDK codec's ONE constant
// (MAX_COMMITMENT_PAYLOAD_BYTES), checked in `prepareOrder` — wherever the
// payload travels, the same cap. The error-loudly posture stands: never fall
// back to a public IPFS pin — a plaintext pin is the exact leak this seam
// closes, and a withheld pin cannot carry the private plaintext the
// counterparty needs to sign.

/**
 * Send the signed `payload` to the seller over the coordination channel (NOT
 * a public IPFS pin), keyed by the commitment's on-chain order hash: sealed to
 * the seller's published key, and never unsealed. The
 * public-verification copy is the WITHHELD standalone agreement pin; this
 * delivers the plaintext the counterparty needs — including any
 * `private`-disposition clause — without it ever touching a public surface.
 * Throws `SealingKeyReadFailedError` or `NoSealingKeyError` with nothing sent
 * and nothing pinned. Returns that order hash.
 */
export async function shareSignedOrder(params: {
    payload: CommitmentPayload;
    recipientAddress: string;
    senderAddress: string;
    walletClient?: WalletMessageSigner | null;
    chainId: number;
    handoffMessaging: CommitmentPayloadRelay;
    evidenceTransport: Pick<IpfsService, "pinJSON" | "buildURI" | "resolveFetchUrl">;
    readKey: SealingKeyReader;
}): Promise<string> {
    const { payload, recipientAddress, senderAddress, walletClient, chainId, handoffMessaging, evidenceTransport, readKey } = params;
    const orderId = commitmentOrderHash(payload.commitment, chainId);
    // The form is decided before anything is pinned (`beforeSend` runs after
    // it): a send to a seller that publishes no key, or whose key could not
    // be read, stops with nothing pinned.
    // Pin the agreement body STANDALONE — WITHHELD of any private-disposition
    // clause (publishAgreement → publicForm) — and remember its witnessed-URI
    // pointer, so the SENDER's own order/audit pages hydrate its PUBLIC shape by
    // hash after a fresh navigation, and anyone can verify the root. The private
    // plaintext is NOT here; it rides the channel below.
    await sendOrder({
        payload,
        recipientAddress,
        senderAddress,
        walletClient: walletClient ?? null,
        carrier: handoffMessaging,
        readKey,
        chainId,
        orderId,
        beforeSend: () =>
            publishAgreement(payload.agreement, { evidenceTransport, holder: { address: senderAddress, chainId } }).then(() => undefined),
    });
    return orderId;
}
