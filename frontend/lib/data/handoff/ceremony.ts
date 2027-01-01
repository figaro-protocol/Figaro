/**
 * ceremony — the ECDH two-message ceremony core the per-order confidential
 * channels share (the address detail, the content delivery, the private
 * filings of one order):
 *
 *   1. The REQUESTING party generates a per-ceremony ephemeral keypair and
 *      sends its public key across the order edge (wallet-signed typed
 *      data naming the ceremony, both wallets, the time and the key).
 *   2. The ANSWERING party encrypts its payload to that key
 *      (`answerExchange`), and sends (own public key, encrypted blob) back — both
 *      wallet-signed; the transport proves nothing (`@figaro-protocol/sdk/handoff`
 *      auth), so the receiver verifies each message's signature against the
 *      order's counterparty and skips failures.
 *   3. The receiver decrypts with its keypair (`openExchange`).
 *
 * Each ceremony scopes its own CORRELATION ID (the channel's `orderId`
 * field): the address ceremony correlates on the bare order hash, the
 * content ceremony on `<orderHash>#content`, the private filings on
 * `<orderHash>#filings` — so two ceremonies on one
 * order never cross keys or blobs, and the wallet signature binds the
 * scoped id (no cross-ceremony replay), the recipient, and the order's chain
 * and contract through the domain the `signAuth` capability signs under.
 * What the blob MEANS — the codec —
 * belongs to each ceremony module, never here.
 */
import { answerExchange, openExchange } from "@figaro-protocol/sdk/handoff";
import type { HandoffChannel, HandoffMessageFields } from "@figaro-protocol/sdk/handoff";
import { getOrCreateOrderEcdhKeypair, getOrderEcdhKeypair, removeCeremonyEcdhKeypair } from "./ecdh";

/** Run `send` with this ceremony's keypair. A keypair this call made is
 *  taken back when the send refuses (the links-only floor's
 *  `NoPushChannelError`, or a transport failure): a stored keypair marks a
 *  request already sent (`useCeremonyChannel`), and nothing was sent. */
async function withCeremonyKeypair<R>(
    myAddress: string,
    ceremonyId: string,
    send: (keypair: ReturnType<typeof getOrCreateOrderEcdhKeypair>) => Promise<R>,
): Promise<R> {
    const existed = getOrderEcdhKeypair(myAddress, ceremonyId) !== null;
    const keypair = getOrCreateOrderEcdhKeypair(myAddress, ceremonyId);
    try {
        return await send(keypair);
    } catch (cause) {
        if (!existed) removeCeremonyEcdhKeypair(myAddress, ceremonyId);
        throw cause;
    }
}

/** The most content, in bytes before encryption, one sealed message carries:
 *  the artifact of a content delivery, or every entry of a delivery of
 *  private filings together. */
export const CEREMONY_MAX_BYTES = 128 * 1024;

/** Wallet capability that signs one channel message's typed data
 *  (`handoffMessageTypedData`) under the order's domain, which the capability
 *  holds — the sender's identity on an untrusted transport. */
export type SignChannelAuth = (fields: HandoffMessageFields) => Promise<`0x${string}`>;

/** What every ceremony of one order is given: the two wallets, the order's
 *  hash and the signing capability. Each ceremony module scopes its own
 *  correlation id from the hash. */
export interface OrderCeremonyParams {
    myAddress: string;
    recipientAddress: string;
    orderId: string;
    signAuth: SignChannelAuth;
}

/** Send this ceremony's own public key to the counterparty, wallet-signed. */
async function sendOwnPubkey(
    channel: HandoffChannel,
    params: {
        myAddress: string;
        recipientAddress: string;
        ceremonyId: string;
        signAuth: SignChannelAuth;
    },
    publicKeyHex: string,
): Promise<void> {
    const ts = Date.now();
    const sig = await params.signAuth({
        kind: "ECDH_PUBKEY", ceremony: params.ceremonyId,
        sender: params.myAddress as `0x${string}`, recipient: params.recipientAddress as `0x${string}`,
        ts, body: publicKeyHex,
    });
    await channel.sendEcdhPubkey({
        recipientAddress: params.recipientAddress,
        orderId: params.ceremonyId,
        pubKeyHex: publicKeyHex,
        senderAddress: params.myAddress,
        sig,
        ts,
    });
}

/** Step 1 — request: per-ceremony ephemeral keypair created (idempotent,
 *  sessionStorage) and its public key sent, wallet-signed. Returns the
 *  public key sent. */
export async function requestCeremonyKey(
    channel: HandoffChannel,
    params: {
        myAddress: string;
        recipientAddress: string;
        ceremonyId: string;
        signAuth: SignChannelAuth;
    },
): Promise<string> {
    return withCeremonyKeypair(params.myAddress, params.ceremonyId, async (keypair) => {
        await sendOwnPubkey(channel, params, keypair.publicKeyHex);
        return keypair.publicKeyHex;
    });
}

/** Step 2 — answer: encrypt `plain` against the requester's public key and
 *  send (own public key, blob), each wallet-signed. Returns the blob so the
 *  caller can anchor its hash on-chain. */
export async function sendCeremonyBlob(
    channel: HandoffChannel,
    params: {
        myAddress: string;
        recipientAddress: string;
        ceremonyId: string;
        recipientPubKeyHex: string;
        plain: string;
        signAuth: SignChannelAuth;
    },
): Promise<{ blobB64: string }> {
    return withCeremonyKeypair(params.myAddress, params.ceremonyId, async (keypair) => {
        const blobB64 = await answerExchange(params.plain, params.recipientPubKeyHex);
        // Our own key travels with the answer, so the counterparty can send
        // content back.
        await sendOwnPubkey(channel, params, keypair.publicKeyHex);
        const sender = params.myAddress as `0x${string}`;
        const recipient = params.recipientAddress as `0x${string}`;
        const blobTs = Date.now();
        const blobSig = await params.signAuth({
            kind: "ECDH_WRAPPED_KEY", ceremony: params.ceremonyId, sender, recipient,
            ts: blobTs, body: blobB64,
        });
        await channel.sendWrappedKey({
            recipientAddress: params.recipientAddress,
            orderId: params.ceremonyId,
            wrappedKeyB64: blobB64,
            senderAddress: params.myAddress,
            sig: blobSig,
            ts: blobTs,
        });
        return { blobB64 };
    });
}

/** Step 3 — decrypt a received blob with this ceremony's own key. Returns
 *  null when the blob doesn't decrypt — a wrong-key or corrupted payload is
 *  absence, not an exception. */
export async function decryptCeremonyBlob(params: {
    myAddress: string;
    ceremonyId: string;
    blobB64: string;
}): Promise<string | null> {
    // Read, never create: a blob was sealed to a key this wallet already sent.
    // With that key purged or swept, nothing can open it.
    const keypair = getOrderEcdhKeypair(params.myAddress, params.ceremonyId);
    if (!keypair) return null;
    try {
        return await openExchange(params.blobB64, keypair.privateKeyHex);
    } catch {
        return null;
    }
}

/** Step 3 with the ceremony's codec: decrypt under `ceremonyId`, then read
 *  the plain text with `decode`. Null where the blob does not decrypt or
 *  `decode` refuses it. */
export async function openCeremonyBlob<T>(
    params: { myAddress: string; blobB64: string },
    ceremonyId: string,
    decode: (plain: string) => T | null,
): Promise<T | null> {
    const plain = await decryptCeremonyBlob({
        myAddress: params.myAddress,
        ceremonyId,
        blobB64: params.blobB64,
    });
    return plain === null ? null : decode(plain);
}
