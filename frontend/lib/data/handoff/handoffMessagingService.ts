import { getHandoffChannel } from "@/lib/data/handoff/channel";
import type { HandoffChannel } from "@figaro-protocol/sdk/handoff";

/** The one wallet-signer shape the handoff surfaces need — exported so
 *  consumers do not re-declare it locally. */
export interface WalletMessageSigner {
    signMessage(params: { message: string }): Promise<`0x${string}`>;
}

interface HandoffMessagingContext {
    address: string;
    walletClient?: WalletMessageSigner | null;
}

export interface HandoffMessagingService {
    getChannel(context: HandoffMessagingContext): Promise<HandoffChannel>;
    sendCommitmentPayload(
        params: HandoffMessagingContext & {
            recipientAddress: string;
            orderId: string;
            payload: string;
        },
    ): Promise<void>;
    subscribeCommitmentPayload(
        params: HandoffMessagingContext & {
            orderId: string;
            callback: (payload: string, senderIdentity: string) => void;
        },
    ): Promise<() => void>;
    subscribeAnyCommitmentPayload(
        params: HandoffMessagingContext & {
            callback: (payload: string, orderId: string) => void;
        },
    ): Promise<() => void>;
}

function resolveWalletMessageSigner(walletClient?: WalletMessageSigner | null) {
    if (!walletClient) {
        return undefined;
    }

    return (message: string) => walletClient.signMessage({ message });
}

class DefaultHandoffMessagingService implements HandoffMessagingService {
    async getChannel({ address, walletClient }: HandoffMessagingContext): Promise<HandoffChannel> {
        return getHandoffChannel(address, resolveWalletMessageSigner(walletClient));
    }

    async sendCommitmentPayload({ recipientAddress, orderId, payload, ...context }: HandoffMessagingContext & {
        recipientAddress: string;
        orderId: string;
        payload: string;
    }): Promise<void> {
        const channel = await this.getChannel(context);
        await channel.sendCommitmentPayload({ recipientAddress, orderId, payload });
    }

    async subscribeCommitmentPayload({ orderId, callback, ...context }: HandoffMessagingContext & {
        orderId: string;
        callback: (payload: string, senderIdentity: string) => void;
    }): Promise<() => void> {
        const channel = await this.getChannel(context);
        return channel.onCommitmentPayload(orderId, callback);
    }

    async subscribeAnyCommitmentPayload({ callback, ...context }: HandoffMessagingContext & {
        callback: (payload: string, orderId: string) => void;
    }): Promise<() => void> {
        const channel = await this.getChannel(context);
        return channel.onAnyCommitmentPayload(callback);
    }

}

export const DEFAULT_HANDOFF_MESSAGING_SERVICE: HandoffMessagingService =
    new DefaultHandoffMessagingService();
