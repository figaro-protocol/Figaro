/**
 * handoffMessagingService — the one seam every page sends an order through
 * and reads the orders that reach the connected wallet from.
 *
 * A send goes out sealed, as `sendOrder` (`./sealedOrders`) prepared it
 * (`sendSealedOrder`); this seam has no unsealed send. A subscription hands
 * its callback the order as text, whichever form it traveled in, since
 * another builder's sender may send one unsealed: a sealed order is opened here, with
 * the sealing keys the wallet keeps in this browser and the reply keys this
 * tab drew (`openInbound`), and handed over under its order id, or under the
 * order id the answer's listener waits on. A sealed order that is not
 * opened is reported to `onSealedUnopened`, by its thread id and the reason
 * (`SealedUnopenedReason`); none is dropped in silence.
 */
import { getHandoffChannel } from "@/lib/data/handoff/channel";
import { hexEqual } from "@/lib/shared/evm";
import type { SealedCommitmentPayloadMessage } from "@figaro-protocol/sdk/handoff";
import { openInbound, type FigaroHandoffChannel, type SealedUnopenedReason } from "./sealedOrders";

export type { SealedUnopenedReason };

/** The sender identity `subscribeCommitmentPayload` hands its callback for
 *  an order that traveled sealed and was opened here; an unsealed order
 *  carries the carrier's own identity of its sender. */
export const SEALED_SENDER_IDENTITY = "sealed";

/** The one wallet-signer shape the handoff surfaces need — exported so
 *  consumers do not re-declare it locally. */
export interface WalletMessageSigner {
    signMessage(params: { message: string }): Promise<`0x${string}`>;
}

interface HandoffMessagingContext {
    address: string;
    walletClient?: WalletMessageSigner | null;
}

/** What a subscription needs to open a sealed order: the chain the page
 *  shows, read when the order arrives. Without one no sealed order is opened,
 *  and each is reported as `no-chain`. */
interface OpeningContext {
    chainId?: () => number | undefined;
}

export interface HandoffMessagingService {
    getChannel(context: HandoffMessagingContext): Promise<FigaroHandoffChannel>;
    sendSealedOrder(
        params: HandoffMessagingContext & {
            recipientAddress: string;
            message: SealedCommitmentPayloadMessage;
        },
    ): Promise<void>;
    subscribeCommitmentPayload(
        params: HandoffMessagingContext & OpeningContext & {
            orderId: string;
            callback: (payload: string, senderIdentity: string) => void;
        },
    ): Promise<() => void>;
    subscribeAnyCommitmentPayload(
        params: HandoffMessagingContext & OpeningContext & {
            callback: (payload: string, orderId: string) => void;
            /** A sealed order reached this wallet and was not opened. */
            onSealedUnopened?: (threadId: string, reason: SealedUnopenedReason) => void;
        },
    ): Promise<() => void>;
}

/** The one signer of a plain message: the wallet's signature over its text. */
export function messageSigner(walletClient: WalletMessageSigner): (message: string) => Promise<`0x${string}`> {
    return (message) => walletClient.signMessage({ message });
}

/** Hand every sealed order addressed to `address` to `onOpened` once opened,
 *  and every other one to `onUnopened` with its reason. The opening never
 *  rejects unhandled. */
function listenSealed(
    channel: FigaroHandoffChannel,
    address: string,
    chainId: OpeningContext["chainId"],
    onOpened: (orderId: string, payload: string) => void,
    onUnopened?: (threadId: string, reason: SealedUnopenedReason) => void,
): () => void {
    return channel.onAnySealedOrder((message) => {
        const cid = chainId?.();
        if (!cid) {
            onUnopened?.(message.threadId, "no-chain");
            return;
        }
        void openInbound(message, { address, chainId: cid })
            .then((result) => {
                if (result.status === "opened") onOpened(result.orderId, result.payload);
                else onUnopened?.(message.threadId, result.status);
            })
            .catch((err: unknown) => {
                console.warn("[handoffMessaging] a sealed order could not be opened:", err);
                onUnopened?.(message.threadId, "failed");
            });
    });
}

/** One unsubscribe for the two listeners of a channel, the readable orders'
 *  and the sealed ones'. */
const both = (readable: () => void, sealed: () => void) => () => {
    readable();
    sealed();
};

class DefaultHandoffMessagingService implements HandoffMessagingService {
    async getChannel({ address, walletClient }: HandoffMessagingContext): Promise<FigaroHandoffChannel> {
        return getHandoffChannel(address, walletClient ? messageSigner(walletClient) : undefined);
    }

    async sendSealedOrder({ recipientAddress, message, ...context }: HandoffMessagingContext & {
        recipientAddress: string;
        message: SealedCommitmentPayloadMessage;
    }): Promise<void> {
        // The recipient is the counterparty: the channel is the one that
        // serves this wallet and the recipient.
        const channel = await getHandoffChannel(context.address, context.walletClient ? messageSigner(context.walletClient) : undefined, recipientAddress);
        await channel.sendSealedOrder({ recipientAddress, message });
    }

    async subscribeCommitmentPayload({ orderId, callback, chainId, ...context }: HandoffMessagingContext & OpeningContext & {
        orderId: string;
        callback: (payload: string, senderIdentity: string) => void;
    }): Promise<() => void> {
        const channel = await this.getChannel(context);
        return both(
            channel.onCommitmentPayload(orderId, callback),
            listenSealed(channel, context.address, chainId, (openedId, payload) => {
                if (hexEqual(openedId, orderId)) callback(payload, SEALED_SENDER_IDENTITY);
            }),
        );
    }

    async subscribeAnyCommitmentPayload({ callback, chainId, onSealedUnopened, ...context }: HandoffMessagingContext & OpeningContext & {
        callback: (payload: string, orderId: string) => void;
        onSealedUnopened?: (threadId: string, reason: SealedUnopenedReason) => void;
    }): Promise<() => void> {
        const channel = await this.getChannel(context);
        return both(
            channel.onAnyCommitmentPayload(callback),
            listenSealed(channel, context.address, chainId, (orderId, payload) => callback(payload, orderId), onSealedUnopened),
        );
    }

}

export const DEFAULT_HANDOFF_MESSAGING_SERVICE: HandoffMessagingService =
    new DefaultHandoffMessagingService();
