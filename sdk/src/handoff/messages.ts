/**
 * @figaro-protocol/sdk/handoff — the handoff wire protocol.
 *
 * The message shapes and the channel interface two wallets speak when an
 * order, or content sealed for one counterparty, travels between them at
 * runtime. The SDK owns the shapes and the cryptography; every transport
 * (XMTP, an in-memory test bus, an inert links-only channel, an endpoint)
 * lives with the consumer, and no carrier is trusted with a sender's
 * identity or with what it carries.
 *
 * Three ways a message travels:
 *
 *   1. `SEALED_COMMITMENT_PAYLOAD` (`SealedCommitmentPayloadMessage`): an
 *      order sealed to the recipient's published sealing key (`sealOrder`,
 *      `openSealedOrder` in `./sealedOrder.js`). The carrier sees a random
 *      thread id, what the recipient derives the secret from and the sealed bytes;
 *      the order, its parties and any reply key are inside. A receiver checks
 *      the message's size before it parses or decrypts anything
 *      (`MAX_SEALED_ORDER_MESSAGE_BYTES`). A reply key inside is answered to
 *      only when the order's counterparty signed it (`./auth.js`).
 *   2. `COMMITMENT_PAYLOAD` (`CommitmentSignatureMessage`): the serialized
 *      `CommitmentPayload` (`@figaro-protocol/sdk/agent`) as unsealed text,
 *      inline and capped at `MAX_COMMITMENT_PAYLOAD_BYTES`, never pinned to
 *      public storage. The SDK adds no encryption to it, so its
 *      confidentiality is the transport's. `prepareForCarrier` never hands
 *      this form over; a receiver reads it when another builder's sender
 *      sends it.
 *   3. The two-message exchange for content sealed to one counterparty after
 *      commit: the party that wants the content sends a temporary public key
 *      (`ECDH_PUBKEY`), and the party that holds it answers with the key the
 *      content is sealed under, wrapped with the shared secret
 *      (`ECDH_WRAPPED_KEY`). Both are safe on a public transport, and each
 *      carries its sender's EIP-712 signature (`./auth.js`).
 *
 * `HandoffChannel` is the transport seam for the two-message exchange and
 * for receiving an unsealed order; it sends no order. A consumer carries the
 * sealed order as a string (`serializeSealedOrderMessage`) over a send of its
 * own. Distinct from
 * `@figaro-protocol/sdk/agent`'s `CoordinationChannel`, which carries the
 * bilateral offer exchange between agents.
 */

/** ECDH public key offer: the key-receiving party sends its per-order
 *  ephemeral public key. Wallet-authenticated (`./auth.js`): the transport
 *  proves nothing, so the sender's wallet signs a `HandoffMessage` naming
 *  this ceremony, both wallets, `ts` and the key's hash under the order's
 *  domain, and the receiver checks it with `verifyHandoffMessage` before
 *  trusting the key. */
export interface EcdhPubkeyMessage {
    type: "ECDH_PUBKEY";
    /** The ceremony's correlation id (signed as `ceremony`). */
    orderId: string;
    /** The sender's public key in its one spelling (`isCanonicalPublicKey`):
     *  X-Wing, or secp256k1 from an older tool. */
    pubKeyHex: string;
    /** Sender's wallet address — the identity the signature proves. */
    senderAddress: string;
    /** EIP-712 signature over `handoffMessageTypedData` (`./auth.js`). */
    sig: string;
    /** The sender's time in Unix milliseconds, signed: a receiver accepts
     *  only a message later than the last it accepted of this kind. */
    ts: number;
}

/** ECDH wrapped key: the AES handoff key wrapped with the ECDH shared
 *  secret. Wallet-authenticated like the pubkey offer (`./auth.js`). */
export interface EcdhWrappedKeyMessage {
    type: "ECDH_WRAPPED_KEY";
    orderId: string;
    /** Base64url blob: 12-byte IV || AES-256-GCM ciphertext, behind the
     *  X-Wing ciphertext when the request named an X-Wing key
     *  (`answerExchange`). Safe to expose publicly. */
    wrappedKeyB64: string;
    /** Sender's wallet address — the identity the signature proves. */
    senderAddress: string;
    /** EIP-712 signature over `handoffMessageTypedData` (`./auth.js`). */
    sig: string;
    /** The sender's time in Unix milliseconds, signed. */
    ts: number;
}

/** An unsealed commitment payload: the JSON-serialized `CommitmentPayload`
 *  (`@figaro-protocol/sdk/agent`) carried INLINE, as plaintext, as another
 *  builder's sender may send it. The SDK sends no order in this form and
 *  adds no encryption to it; a receiver reads it through
 *  `HandoffChannel.onCommitmentPayload`. */
export interface CommitmentSignatureMessage {
    type: "COMMITMENT_PAYLOAD";
    orderId: string;
    /** The JSON-serialized `CommitmentPayload`, delivered inline. */
    payload: string;
    ts: number;
}

/** An order sealed to the recipient's published sealing key
 *  (`sealOrder` in `./sealedOrder.js`). Everything here is what a carrier
 *  sees; the recipient's address, the order and any signed reply key are
 *  inside `sealedB64`. A receiver parses one with `parseSealedOrderMessage`,
 *  which refuses a message over `MAX_SEALED_ORDER_MESSAGE_BYTES` before it
 *  decodes it. */
export interface SealedCommitmentPayloadMessage {
    type: "SEALED_COMMITMENT_PAYLOAD";
    /** 32 random bytes, `0x` and 64 lowercase hex characters, drawn by the
     *  sender for the exchange. An answer carries the same id. It is never
     *  the order hash, so a carrier cannot join the message to the order's
     *  events on the chain. */
    threadId: string;
    /** What the recipient derives the secret from (`SealedMessage`). */
    ephemeralPublicKeyHex: string;
    /** Base64url: 12-byte IV || AES-256-GCM ciphertext of the padded sealed format. */
    sealedB64: string;
}

export type ChannelMessage =
    | EcdhPubkeyMessage
    | EcdhWrappedKeyMessage
    | CommitmentSignatureMessage;

// ── Channel interface ──────────────────────────────────────────

/** The transport seam the handoff protocol runs over. Implementations carry
 *  each `ChannelMessage` shape between two wallet addresses; sender identity
 *  metadata is transport-specific (an XMTP inbox id, a wallet address, …). */
export interface HandoffChannel {
    /** Send a per-order ephemeral ECDH public key (safe to expose; the
     *  sender pre-signs — see `./auth.js`). */
    sendEcdhPubkey(params: {
        recipientAddress: string;
        orderId: string;
        pubKeyHex: string;
        senderAddress: string;
        sig: string;
        /** The time the sender signed; the channel sends it unchanged. */
        ts: number;
    }): Promise<void>;

    /** Subscribe to incoming ECDH public keys for `orderId`. Delivers the
     *  FULL message and keeps listening — the receiver verifies each one
     *  (`verifyHandoffMessage`) and skips failures;
     *  a forged message must never end the subscription. `senderIdentity`
     *  is transport metadata only — NEVER identity. */
    onEcdhPubkey(
        orderId: string,
        callback: (msg: EcdhPubkeyMessage, senderIdentity: string) => void,
    ): () => void;

    /** Send an ECDH-wrapped handoff key (safe to expose; pre-signed). */
    sendWrappedKey(params: {
        recipientAddress: string;
        orderId: string;
        wrappedKeyB64: string;
        senderAddress: string;
        sig: string;
        /** The time the sender signed; the channel sends it unchanged. */
        ts: number;
    }): Promise<void>;

    /** Subscribe to incoming ECDH-wrapped keys for `orderId` — same
     *  full-message, verify-and-skip contract as `onEcdhPubkey`. */
    onWrappedKey(
        orderId: string,
        callback: (msg: EcdhWrappedKeyMessage, senderIdentity: string) => void,
    ): () => void;

    /** Subscribe to incoming unsealed commitment payloads for `orderId`, as
     *  another builder's sender may send them. The channel has no unsealed
     *  send: an order goes sealed to its recipient's published key
     *  (`prepareForCarrier`), over a send of the implementation's own. */
    onCommitmentPayload(
        orderId: string,
        callback: (payload: string, senderIdentity: string) => void,
    ): () => void;

    /** Subscribe to ANY incoming commitment payload for the connected wallet. */
    onAnyCommitmentPayload(
        callback: (payload: string, orderId: string) => void,
    ): () => void;

    /** Tear down the channel (close the transport client, etc.). */
    destroy(): void;
}
