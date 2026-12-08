/**
 * @figaro-protocol/sdk/handoff — the handoff coordination wire protocol.
 *
 * The message shapes and channel interface two wallets speak when a pending
 * commitment, or content sealed for one counterparty, travels between them
 * at runtime:
 *
 *   1. The key-receiving party generates a per-order ephemeral keypair and
 *      sends its public key (`ECDH_PUBKEY`).
 *   2. Both sides independently derive the same ECDH shared secret
 *      (`./ecdh.js` — direction-sensitive; see its doc).
 *   3. The key-sending party wraps the AES handoff key with the shared
 *      secret and sends the blob publicly (`ECDH_WRAPPED_KEY`).
 *   4. The receiver unwraps → holds the AES key → opens the sealed payload.
 *
 * `COMMITMENT_PAYLOAD` carries the serialized `CommitmentPayload` (see
 * `@figaro-protocol/sdk/agent`) INLINE, capped at `MAX_COMMITMENT_PAYLOAD_BYTES` by
 * receivers — never a public IPFS pin: the payload can carry the private
 * plaintext the counterparty needs to sign, and a plaintext pin is the exact
 * leak this channel exists to close (audit F Arm 2 replaced the earlier
 * CID-pointer model).
 *
 * The two ECDH shapes are safe to expose on a public transport: keys travel
 * either as ephemeral public keys or wrapped under the ECDH secret, and each
 * carries its sender's EIP-712 signature (`./auth.js`). `COMMITMENT_PAYLOAD` is
 * not: the SDK sends its payload as plaintext inside the message, so its
 * confidentiality is the transport's — an end-to-end encrypted one such as
 * an XMTP DM, never a public one.
 *
 * `HandoffChannel` is the transport seam — implementations (XMTP, an
 * in-memory test bus, an inert links-only null channel) live with the
 * consumer; the SDK owns only the wire vocabulary. Distinct from
 * `@figaro-protocol/sdk/agent`'s `CoordinationChannel`, which carries the bilateral
 * OFFER exchange between agents — different exchange, different vocabulary.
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
    /** Compressed secp256k1 public key hex (66 chars, unprefixed). */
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
    /** Base64url blob: 12-byte IV || AES-256-GCM ciphertext of the handoff
     *  key. Safe to expose publicly. */
    wrappedKeyB64: string;
    /** Sender's wallet address — the identity the signature proves. */
    senderAddress: string;
    /** EIP-712 signature over `handoffMessageTypedData` (`./auth.js`). */
    sig: string;
    /** The sender's time in Unix milliseconds, signed. */
    ts: number;
}

/** Commitment payload delivery: the JSON-serialized `CommitmentPayload`
 *  (`@figaro-protocol/sdk/agent`) carried INLINE, as plaintext, over the
 *  `HandoffChannel` transport. The SDK adds no encryption of its own, so the
 *  payload is confidential only over a transport that is end-to-end
 *  encrypted (an XMTP DM is). Carrying it here rather than pinning it to
 *  public IPFS is the paid-edge seam's transport half: over such a transport
 *  a `private`-disposition clause's plaintext reaches only the counterparty,
 *  never a public surface (audit F Arm 2). The public-verification copy is the WITHHELD standalone
 *  agreement pin (`publishAgreement`); this delivers the plaintext the
 *  counterparty needs to sign. */
export interface CommitmentSignatureMessage {
    type: "COMMITMENT_PAYLOAD";
    orderId: string;
    /** The JSON-serialized `CommitmentPayload`, delivered inline. */
    payload: string;
    ts: number;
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

    /** Deliver a JSON-serialized commitment payload INLINE for dual-signature
     *  collection, as plaintext, never pinned to public IPFS. The SDK does not
     *  encrypt it: an implementation keeps a `private`-disposition clause's
     *  plaintext between the parties only by carrying it over an end-to-end
     *  encrypted transport (audit F Arm 2). */
    sendCommitmentPayload(params: {
        recipientAddress: string;
        orderId: string;
        payload: string;
    }): Promise<void>;

    /** Subscribe to incoming commitment payloads for `orderId`. */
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
