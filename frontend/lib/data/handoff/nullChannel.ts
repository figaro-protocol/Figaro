/**
 * Inert HandoffChannel: the links-only floor.
 *
 * When no registered transport serves a wallet and its counterparty
 * (`getHandoffChannel` in `./channel`), coordination happens out-of-band
 * through the share/receive URI flow: the counter-party opens a shared link,
 * no broker relays anything. This channel therefore carries nothing: every
 * subscription returns an inert unsubscribe, and every send REFUSES
 * (`NoPushChannelError`). A caller reads a resolved send as "the counterparty
 * has it": a relayed signed order is dropped from the party's own copy, and a
 * ceremony's request is marked sent or its blob anchored on-chain as
 * delivered. A send that carries nothing must never resolve. The channel
 * exists so the factory can answer with the floor WITHOUT loading any
 * transport, while callers keep the same interface every transport offers.
 */
import type { FigaroHandoffChannel } from "./sealedOrders";

/** The refusal's text. The floor serves a pair no registered transport serves,
 *  and a wallet not yet asked to sign (`getHandoffChannel` does not keep the
 *  latter, so a later send may reach a transport); what the party does next
 *  is each caller's to say. */
export const NO_PUSH_CHANNEL_LINE =
    "No push channel is open between this wallet and the counterparty (no transport this site carries serves both, or the wallet has not been asked to sign yet), so nothing was sent.";

/** The refusal of every send on the links-only floor: nothing was sent. */
export class NoPushChannelError extends Error {
    constructor() {
        super(NO_PUSH_CHANNEL_LINE);
        this.name = "NoPushChannelError";
    }
}

/** Create an inert coordination channel (no push transport). */
export function createNullChannel(): FigaroHandoffChannel {
    const noopUnsubscribe = () => {};
    return {
        async sendEcdhPubkey() { throw new NoPushChannelError(); },
        onEcdhPubkey() { return noopUnsubscribe; },
        async sendWrappedKey() { throw new NoPushChannelError(); },
        onWrappedKey() { return noopUnsubscribe; },
        onCommitmentPayload() { return noopUnsubscribe; },
        onAnyCommitmentPayload() { return noopUnsubscribe; },
        async sendSealedOrder() { throw new NoPushChannelError(); },
        onAnySealedOrder() { return noopUnsubscribe; },
        destroy() {},
    };
}
