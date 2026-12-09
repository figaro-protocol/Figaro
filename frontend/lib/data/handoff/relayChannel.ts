/**
 * relayChannel — the handoff relay's PRE-COMMIT cell speaking the
 * `CoordinationChannel` interface (the one-seam rule).
 *
 * The dispatch race races over `CoordinationChannel`, period: agent
 * candidates answer over HTTP/A2A, wallet candidates answer over THIS
 * adapter — publish the draft on the relay keyed by the commitment's order
 * hash, await the counterparty's reply on the same key. The adapter covers
 * ONLY the pre-commit offer exchange; everything else the handoff family
 * carries (ECDH ceremonies, address detail, post-commit delivery) is its own
 * and never enters a race.
 *
 * `sendOffer` resolves with the counterparty's first WELL-FORMED reply
 * (deserializable, size-capped, and of the kind the payload sent asks for —
 * transport-level shape filtering; cryptographic verification is the race
 * engine's, one path). A whole draft asks for a countersignature; a draft in
 * its public form (a private clause withheld) asks for an unsigned answer
 * that says the candidate is available (`expectedReply`). The winner of a
 * public-form race then receives the draft whole under the same key, so the
 * kind is what tells its countersignature from its earlier answer. It
 * resolves `null` only at `close()` — the caller's race window, not this
 * adapter, decides when waiting ends.
 */
import {
    deserializeCommitmentPayload,
    serializeCommitmentPayload,
    withholdsContent,
    MAX_COMMITMENT_PAYLOAD_BYTES,
    type CommitmentPayload,
    type CoordinationChannel,
} from "@figaro-protocol/sdk/agent";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import type { HandoffMessagingService, WalletMessageSigner } from "./handoffMessagingService";
import { NoPushChannelError } from "./nullChannel";

/** The two relay capabilities the pre-commit cell uses — structural, so the
 *  adapter names no concrete transport. */
type CommitmentPayloadWire = Pick<
    HandoffMessagingService,
    "sendCommitmentPayload" | "subscribeCommitmentPayload"
>;

/**
 * Relay one commitment payload to a counterparty, keyed by the commitment's
 * order hash — the ONE relay-send mechanic (race drafts out, countersigned
 * replies back, the fully-signed last mile). Delivered INLINE over the
 * handoff channel (audit F Arm 2), never a public IPFS pin. Confidentiality
 * is the transport's own: the XMTP channel encrypts end to end, the mock and
 * null channels do not, and nothing here encrypts the payload. What the
 * counterparty checks is the payload's signatures, never its secrecy.
 *
 * A QUOTE answers under the REQUEST's id (`threadOrderId`): a counter-draft
 * is a different struct by construction (the candidate re-priced it), and the
 * buyer listens on the id of the draft they sent.
 */
export async function relayCommitmentPayload(params: {
    payload: CommitmentPayload;
    recipientAddress: string;
    senderAddress: string;
    walletClient?: WalletMessageSigner | null;
    chainId: number;
    handoffMessaging: Pick<HandoffMessagingService, "sendCommitmentPayload">;
    threadOrderId?: string;
}): Promise<string> {
    const orderId = params.threadOrderId ?? commitmentOrderHash(params.payload.commitment, params.chainId);
    const serialized = serializeCommitmentPayload(params.payload);
    if (new TextEncoder().encode(serialized).length > MAX_COMMITMENT_PAYLOAD_BYTES) {
        throw new Error("Payload too large to relay over the coordination channel.");
    }
    await params.handoffMessaging.sendCommitmentPayload({
        address: params.senderAddress,
        walletClient: params.walletClient,
        recipientAddress: params.recipientAddress,
        orderId,
        payload: serialized,
    });
    return orderId;
}

/**
 * Is `reply` the kind of answer `sent` asks for? A draft in its public form
 * (`withholdsContent`) asks for an unsigned answer that says the candidate is
 * available; every other draft asks for a seller's countersignature. The
 * buyer's own draft echoing on the key is neither.
 */
function expectedReply(sent: CommitmentPayload, reply: CommitmentPayload): boolean {
    if (withholdsContent(sent.agreement)) return reply.available === true && !reply.sellerSig && !reply.buyerSig;
    return !!reply.sellerSig && reply.available === undefined;
}

export interface RelayChannelDeps {
    handoffMessaging: CommitmentPayloadWire;
    senderAddress: string;
    walletClient?: WalletMessageSigner | null;
    chainId: number;
}

/** A `CoordinationChannel` whose lifetime the caller owns: `close()` releases
 *  every relay subscription and resolves still-waiting `sendOffer`s null.
 *  `noPushChannel()` says whether a send was refused because no push channel
 *  is open for the sender (`NoPushChannelError`): that draft was never sent,
 *  which a race reports apart from a seller that did not answer. */
export interface RelayCoordinationChannel extends CoordinationChannel {
    close(): void;
    noPushChannel(): boolean;
}

export function createRelayCoordinationChannel(deps: RelayChannelDeps): RelayCoordinationChannel {
    const unsubs: Array<() => void> = [];
    const settles: Array<(p: CommitmentPayload | null) => void> = [];
    let closed = false;
    let refusedNoPush = false;

    return {
        async sendOffer(seller, draft) {
            if (closed) return null;
            const orderId = commitmentOrderHash(draft.commitment, deps.chainId);
            return new Promise<CommitmentPayload | null>((resolve) => {
                let settled = false;
                const settle = (p: CommitmentPayload | null) => {
                    if (settled) return;
                    settled = true;
                    resolve(p);
                };
                settles.push(settle);
                void (async () => {
                    try {
                        // Subscribe FIRST, relay second — a fast counterparty
                        // must not reply into the void.
                        const unsub = await deps.handoffMessaging.subscribeCommitmentPayload({
                            address: deps.senderAddress,
                            walletClient: deps.walletClient ?? null,
                            orderId,
                            callback: (payloadJson: string) => {
                                try {
                                    if (new TextEncoder().encode(payloadJson).length > MAX_COMMITMENT_PAYLOAD_BYTES) return;
                                    const payload = deserializeCommitmentPayload(payloadJson);
                                    // The buyer's own relayed draft can echo on
                                    // the same key, and an answer the winner
                                    // gave the public form stays on it: keep
                                    // listening until the reply is the kind
                                    // this draft asks for.
                                    if (!expectedReply(draft, payload)) return;
                                    settle(payload);
                                } catch {
                                    // Malformed — ignore; the window closes the race.
                                }
                            },
                        });
                        unsubs.push(unsub);
                        await relayCommitmentPayload({
                            payload: draft,
                            recipientAddress: seller,
                            senderAddress: deps.senderAddress,
                            walletClient: deps.walletClient,
                            chainId: deps.chainId,
                            handoffMessaging: deps.handoffMessaging,
                        });
                    } catch (cause: unknown) {
                        if (cause instanceof NoPushChannelError) refusedNoPush = true;
                        settle(null);
                    }
                })();
            });
        },
        noPushChannel() { return refusedNoPush; },
        close() {
            closed = true;
            for (const unsub of unsubs.splice(0)) unsub();
            for (const settle of settles.splice(0)) settle(null);
        },
    };
}
