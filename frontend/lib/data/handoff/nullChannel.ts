/**
 * Inert HandoffChannel for the `links-only` transport (the default).
 *
 * When a wallet has NOT opted into a push transport, coordination happens
 * out-of-band through the share/receive URI flow: the counter-party opens a
 * shared link, no broker relays anything. This channel therefore carries
 * nothing: every subscription returns an inert unsubscribe, and every send
 * REFUSES (`NoPushChannelError`). A caller reads a resolved send as "the
 * counterparty has it": a relayed signed order is dropped from the party's
 * own copy, and a ceremony's request is marked sent or its blob anchored
 * on-chain as delivered. A send that carries nothing must never resolve. The
 * channel exists so the channel factory can honor the `links-only` floor
 * WITHOUT loading or initializing the XMTP chunk, while callers keep the same
 * interface they use for the mock and XMTP channels.
 */
import type { HandoffChannel } from "@figaro-protocol/sdk/handoff";

/** The refusal's text. The floor serves a wallet with no XMTP inbox and a
 *  wallet not yet asked to sign (`getHandoffChannel` does not cache the
 *  latter, so a later send may reach the inbox); what the party does next
 *  is each caller's to say. */
export const NO_PUSH_CHANNEL_LINE =
    "No push channel is open for this wallet (it has no XMTP inbox, or the wallet has not been asked to sign yet), so nothing was sent.";

/** The refusal of every send on the links-only floor: nothing was sent. */
export class NoPushChannelError extends Error {
    constructor() {
        super(NO_PUSH_CHANNEL_LINE);
        this.name = "NoPushChannelError";
    }
}

/** Create an inert coordination channel (no push transport). */
export function createNullChannel(): HandoffChannel {
    const noopUnsubscribe = () => {};
    return {
        async sendHandoffKey() { throw new NoPushChannelError(); },
        onHandoffKey() { return noopUnsubscribe; },
        async sendEcdhPubkey() { throw new NoPushChannelError(); },
        onEcdhPubkey() { return noopUnsubscribe; },
        async sendWrappedKey() { throw new NoPushChannelError(); },
        onWrappedKey() { return noopUnsubscribe; },
        async sendCommitmentPayload() { throw new NoPushChannelError(); },
        onCommitmentPayload() { return noopUnsubscribe; },
        onAnyCommitmentPayload() { return noopUnsubscribe; },
        destroy() {},
    };
}
