/**
 * relayChannel — the handoff relay's PRE-COMMIT cell speaking the
 * `CoordinationChannel` interface (the one-seam rule).
 *
 * The dispatch race races over `CoordinationChannel`, period: agent
 * candidates answer over HTTP/A2A, wallet candidates answer over THIS
 * adapter — send the draft to the candidate, await the counterparty's reply
 * under the draft's order hash. The adapter covers ONLY the pre-commit offer
 * exchange; everything else the handoff family carries (ECDH ceremonies,
 * address detail, post-commit delivery) is its own and never enters a race.
 *
 * Every draft and every answer goes in the form `prepareOrder`
 * (`./sealedOrders`) gives: sealed to the recipient's published key, and
 * not sent at all to a recipient that publishes none. A draft travels on a
 * random thread id; its answer comes back on that thread, is opened with the
 * sealing key this browser keeps for the buyer, and is handed to the listener
 * under the draft's order hash (`handoffMessagingService`).
 *
 * `sendOffer` resolves with the counterparty's first WELL-FORMED reply
 * (deserializable, size-capped, and of the kind the payload sent asks for —
 * transport-level shape filtering; cryptographic verification is the race
 * engine's, one path). A whole draft asks for a countersignature; a draft in
 * its public form (a private clause withheld) asks for an unsigned answer
 * that says the candidate is available (`expectedReply`). Both go sealed, by
 * the same rule. The winner of a public-form race then receives the draft
 * whole under the same order hash, so the kind is what tells its
 * countersignature from its earlier answer. It resolves `null` only at
 * `close()` — the caller's race window, not this adapter, decides when
 * waiting ends — or when the draft was not sent; `notSent()` says why.
 */
import {
    deserializeCommitmentPayload,
    withholdsContent,
    payloadOverLimit,
    type CommitmentPayload,
    type CoordinationChannel,
} from "@figaro-protocol/sdk/agent";
import type { SealedReplyKey } from "@figaro-protocol/sdk/handoff";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import { SEALED_SENDER_IDENTITY, type HandoffMessagingService, type WalletMessageSigner } from "./handoffMessagingService";
import { NoPushChannelError } from "./nullChannel";
import {
    sendOrder,
    type OrderForm,
    type SealingKeyReader,
} from "./sealedOrders";
import { sealingKeyHoldOf } from "@/lib/shared/sealingKeyHoldLine";

/** The two relay capabilities the pre-commit cell uses — structural, so the
 *  adapter names no concrete transport. */
type CommitmentPayloadWire = Pick<HandoffMessagingService, "sendSealedOrder" | "subscribeCommitmentPayload">;

/**
 * Relay one order to a counterparty — the ONE relay-send mechanic (race
 * drafts out, countersigned replies back). Delivered INLINE over the handoff
 * channel, never a public IPFS pin, in the form `prepareOrder` gives: sealed
 * to the counterparty's published key, or to the reply key it signed into the
 * order this answers; never unsealed. An XMTP direct message also encrypts
 * it end to end. Returns the order id and the form it went in. Throws `SealingKeyReadFailedError`,
 * `NoSealingKeyError` or `ReplyKeyRefusedError` with nothing sent.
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
    handoffMessaging: Pick<HandoffMessagingService, "sendSealedOrder">;
    readKey: SealingKeyReader;
    threadOrderId?: string;
    /** A draft asks for an answer: the thread is awaited, and `reply` is the
     *  buyer's signed reply key when its profile publishes none it keeps. */
    awaitAnswer?: boolean;
    reply?: SealedReplyKey;
}): Promise<{ orderId: string; form: OrderForm["form"] }> {
    const orderId = params.threadOrderId ?? commitmentOrderHash(params.payload.commitment, params.chainId);
    return sendOrder({
        payload: params.payload,
        recipientAddress: params.recipientAddress,
        senderAddress: params.senderAddress,
        walletClient: params.walletClient,
        carrier: params.handoffMessaging,
        readKey: params.readKey,
        chainId: params.chainId,
        orderId,
        ...(params.awaitAnswer ? { awaitAnswer: true } : {}),
        ...(params.reply ? { reply: params.reply } : {}),
    });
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
    readKey: SealingKeyReader;
    /** The buyer's signed reply key for each draft, by seller; absent when
     *  its profile publishes the key this browser keeps. */
    replyFor?: (seller: string) => SealedReplyKey | undefined;
}

/** Why a draft was never sent: no push channel open for this wallet, a
 *  candidate that publishes no sealing key or one its wallet did not sign,
 *  or a candidate whose profile could not be read. */
export interface RelayNotSent {
    noPushChannel: boolean;
    noSealingKey: number;
    unboundKey: number;
    keyReadFailed: number;
}

/** Count a draft that was held for its seller's key under its case; any
 *  other failure is not counted. */
export function countUnsent(into: Omit<RelayNotSent, "noPushChannel">, cause: unknown): void {
    const hold = sealingKeyHoldOf(cause);
    if (hold === "no-key") into.noSealingKey += 1;
    else if (hold === "unbound-key") into.unboundKey += 1;
    else if (hold === "read-failed") into.keyReadFailed += 1;
}

/** A `CoordinationChannel` whose lifetime the caller owns: `close()` releases
 *  every relay subscription and resolves still-waiting `sendOffer`s null.
 *  `notSent()` says which drafts were never sent and why, which a race
 *  reports apart from a seller that did not answer. */
export interface RelayCoordinationChannel extends CoordinationChannel {
    close(): void;
    notSent(): RelayNotSent;
}

export function createRelayCoordinationChannel(deps: RelayChannelDeps): RelayCoordinationChannel {
    const unsubs: Array<() => void> = [];
    const settles: Array<(p: CommitmentPayload | null) => void> = [];
    let closed = false;
    const notSent: RelayNotSent = { noPushChannel: false, noSealingKey: 0, unboundKey: 0, keyReadFailed: 0 };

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
                            chainId: () => deps.chainId,
                            orderId,
                            callback: (payloadJson: string, senderIdentity: string) => {
                                // A draft goes sealed, so only a sealed
                                // answer, opened here, is read.
                                if (senderIdentity !== SEALED_SENDER_IDENTITY) return;
                                try {
                                    if (payloadOverLimit(payloadJson)) return;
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
                        const reply = deps.replyFor?.(seller);
                        await relayCommitmentPayload({
                            payload: draft,
                            recipientAddress: seller,
                            senderAddress: deps.senderAddress,
                            walletClient: deps.walletClient,
                            chainId: deps.chainId,
                            handoffMessaging: deps.handoffMessaging,
                            readKey: deps.readKey,
                            awaitAnswer: true,
                            ...(reply ? { reply } : {}),
                        });
                    } catch (cause: unknown) {
                        if (cause instanceof NoPushChannelError) notSent.noPushChannel = true;
                        else countUnsent(notSent, cause);
                        settle(null);
                    }
                })();
            });
        },
        notSent() { return { ...notSent }; },
        close() {
            closed = true;
            for (const unsub of unsubs.splice(0)) unsub();
            for (const settle of settles.splice(0)) settle(null);
        },
    };
}
