/**
 * Key agreement + AES-GCM wrapping for the handoff protocol.
 *
 * Every message is encrypted to one public key, an X-Wing key
 * (`./sealingKey.js`). The sender draws a fresh secret that only the key's
 * holder can derive again; what the holder derives it from (the X-Wing
 * ciphertext) travels with the message. The secret passes HKDF-SHA256, under
 * a name of its own for each use, and the message is encrypted with
 * AES-256-GCM.
 *
 * Hex conventions match the wire protocol: outputs are unprefixed lowercase.
 */
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { isAddressHex, isBytesHex, isPlainRecord } from "../types.js";
import { assertOrderWithinLimit } from "../agent/coordination.js";
import { isCanonicalPublicKey, SEALING_KEY_SCHEME, sealingPublicKey } from "./sealingKey.js";
import {
    verifyPublishedSealingKey,
    type PublishedSealingKey,
    type PublishedSealingKeyField,
    type UnboundSealingKeyReason,
} from "./auth.js";

// ── Keypairs ───────────────────────────────────────────────────

export interface EphemeralKeypair {
    /** Hex-encoded 32-byte private key (unprefixed). */
    privateKeyHex: string;
    /** The public key in its one spelling (`isCanonicalPublicKey`). */
    publicKeyHex: string;
}

/** A fresh keypair that others seal to: for a single order, or for a member
 *  to publish. It is an X-Wing key, of `SEALING_KEY_SCHEME`. */
export function generateOrderKeypair(): EphemeralKeypair {
    const { secretKey, publicKey } = xwing.keygen();
    return { privateKeyHex: bytesToHex(secretKey), publicKeyHex: bytesToHex(publicKey) };
}

// ── One message to one public key ──────────────────────────────

/** An X-Wing ciphertext: 1,120 bytes as unprefixed lowercase hex. */
const ENCAPSULATED_KEY_BYTES = 1120;
const ENCAPSULATED_KEY_RE = /^[0-9a-f]{2240}$/;

/** Is `value` an X-Wing ciphertext in its one spelling? */
export function isEncapsulatedKey(value: unknown): value is string {
    return typeof value === "string" && ENCAPSULATED_KEY_RE.test(value);
}

/** `HKDF-SHA256(the X-Wing shared secret)` with no salt, 32 bytes out. `use`
 *  is the `info`: a secret of one use is never a secret of another, even when
 *  one key serves both. */
function secretOf(shared: Uint8Array, use: string): string {
    return bytesToHex(hkdf(sha256, shared, undefined, new TextEncoder().encode(use), 32));
}

/** A fresh secret only the holder of `publicKeyHex` can derive again, and what
 *  it derives it from. */
function secretFor(publicKeyHex: string, use: string): { encapsulatedKeyHex: string; secretHex: string } {
    const { cipherText, sharedSecret } = xwing.encapsulate(hexToBytes(publicKeyHex));
    return { encapsulatedKeyHex: bytesToHex(cipherText), secretHex: secretOf(sharedSecret, use) };
}

/** The holder's half of `secretFor`. A wrong key derives another secret, and
 *  the AES-GCM tag then fails. */
function secretFrom(encapsulatedKeyHex: string, privateKeyHex: string, use: string): string {
    return secretOf(xwing.decapsulate(hexToBytes(encapsulatedKeyHex), hexToBytes(privateKeyHex)), use);
}

/** The HKDF `info` of the two-message exchange; a sealed message's is
 *  `SEALING_KEY_SCHEME`. */
const EXCHANGE_USE = "figaro:order-exchange:v1";

// ── AES-GCM wrapping under the shared secret ───────────────────

/** Standard base64 as unpadded base64url: the other two letters, no `=`. */
export function b64ToB64Url(b64: string): string {
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

/** The unpadded base64url text of `bytes` (RFC 4648 § 5). `btoa` and `atob`
 *  are in Node, in a page and in a worker alike. */
export function b64UrlEncode(bytes: Uint8Array): string {
    let binary = "";
    bytes.forEach((b) => (binary += String.fromCharCode(b)));
    return b64ToB64Url(btoa(binary));
}

/** Whether a text is unpadded base64url: only the alphabet, and a length a
 *  whole number of bytes can have. The empty text is one, of no bytes. */
export const isBase64Url = (b64: string) => /^[A-Za-z0-9_-]*$/.test(b64) && b64.length % 4 !== 1;

/** The bytes of an unpadded base64url text (RFC 4648 § 5). Throws for a text
 *  that is not one, in place of passing over the characters it cannot read. */
export function b64UrlDecode(b64: string): Uint8Array {
    if (!isBase64Url(b64)) throw new Error("not base64url");
    const padded = b64.replace(/-/g, "+").replace(/_/g, "/");
    const pad = padded.length % 4 === 0 ? 0 : 4 - (padded.length % 4);
    const binary = atob(padded + "=".repeat(pad));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** The bytes of a base64url text in its one canonical unpadded form
 *  (RFC 7515 § 2): only the alphabet, a length a whole number of bytes can
 *  have, and no stray bits in the last character, so no two texts decode to
 *  the same bytes. A text in any other form is not decoded: the answer is
 *  then the rule it breaks, in words a caller puts after "… is ". */
export function b64UrlDecodeCanonical(b64: string): Uint8Array | "not base64url" | "not canonical base64url" {
    if (b64 === "" || !isBase64Url(b64)) return "not base64url";
    const bytes = b64UrlDecode(b64);
    return b64UrlEncode(bytes) === b64 ? bytes : "not canonical base64url";
}

/** The AES-256-GCM key of a 32-byte shared secret, for one use. */
async function importSharedKey(sharedSecretHex: string, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
    const rawKey = hexToBytes(sharedSecretHex.replace(/^0x/, ""));
    return crypto.subtle.importKey("raw", rawKey.buffer as ArrayBuffer, { name: "AES-GCM" }, false, [usage]);
}

/**
 * Encrypt any string payload (an AES key, an addressee block, …) under a
 * 32-byte secret.
 *
 * Produces a base64url blob: 12-byte IV || AES-256-GCM ciphertext.
 * Safe to transmit over any public channel.
 */
export async function wrapWithSharedSecret(
    keyB64: string,
    sharedSecretHex: string,
): Promise<string> {
    const aesKey = await importSharedKey(sharedSecretHex, "encrypt");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        aesKey,
        new TextEncoder().encode(keyB64),
    );
    const combined = new Uint8Array(iv.byteLength + ct.byteLength);
    combined.set(iv, 0);
    combined.set(new Uint8Array(ct), 12);
    return b64UrlEncode(combined);
}

/**
 * Decrypt a payload produced by `wrapWithSharedSecret`.
 *
 * Input is the base64url blob produced by `wrapWithSharedSecret`.
 * Returns the original string payload.
 */
export async function unwrapWithSharedSecret(
    wrappedB64: string,
    sharedSecretHex: string,
): Promise<string> {
    const aesKey = await importSharedKey(sharedSecretHex, "decrypt");
    const combined = b64UrlDecode(wrappedB64);
    const iv = combined.slice(0, 12);
    const ct = combined.slice(12);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ct);
    return new TextDecoder().decode(plain);
}

// ── The answer of the two-message exchange ─────────────────────

/**
 * Encrypt `plain` to the public key a requester sent (`ECDH_PUBKEY`): the text
 * of the `ECDH_WRAPPED_KEY` message that answers it, base64url of the X-Wing
 * ciphertext (1,120 bytes), the 12-byte IV and the AES-256-GCM ciphertext.
 * Throws when the key is not in its one spelling.
 */
export async function answerExchange(plain: string, requesterPublicKeyHex: string): Promise<string> {
    if (!isCanonicalPublicKey(requesterPublicKeyHex)) throw new Error("The requester's key is not a public key this SDK can encrypt to.");
    const { encapsulatedKeyHex, secretHex } = secretFor(requesterPublicKeyHex, EXCHANGE_USE);
    const wrapped = await wrapWithSharedSecret(plain, secretHex);
    return b64UrlEncode(concatBytes(hexToBytes(encapsulatedKeyHex), b64UrlDecode(wrapped)));
}

/** Open the answer to a request with the private key the request was made
 *  with. Rejects when the key does not open it. */
export async function openExchange(answerB64: string, privateKeyHex: string): Promise<string> {
    const bytes = b64UrlDecode(answerB64);
    const encapsulatedKeyHex = bytesToHex(bytes.slice(0, ENCAPSULATED_KEY_BYTES));
    return unwrapWithSharedSecret(
        b64UrlEncode(bytes.slice(ENCAPSULATED_KEY_BYTES)),
        secretFrom(encapsulatedKeyHex, privateKeyHex, EXCHANGE_USE),
    );
}

// ── Sealing to a published key ─────────────────────────────────

/**
 * A message sealed to a recipient's published public key, so a carrier that
 * holds it reads nothing of what it carries.
 *
 * The sender draws a fresh X-Wing secret for each message, and its ciphertext
 * travels beside the sealed bytes. The secret passes HKDF-SHA256 with the
 * `info` `figaro:sealed-message:v1`, so a sealing secret is never a secret of
 * the per-order exchange, and the message is encrypted under the result
 * (`wrapWithSharedSecret`: AES-256-GCM, a random 12-byte IV). A carrier that
 * swaps the X-Wing ciphertext makes another secret, and the message no longer
 * opens.
 *
 * Inside the sealed bytes: the format version, the recipient's address, the
 * recipient's public key as the sender read it, the payload, and, when the
 * sender asks for a sealed answer, a reply key with its sender's wallet
 * signature (`SealedReplyKey`). The plaintext is padded with spaces to a
 * power-of-two length of at least 1 KiB, so the carrier learns the size only
 * to within a factor of two.
 *
 * Sealing does not say who sent a message: anyone may seal to a public key.
 * What proves the sender is inside the payload (for a signed order, the
 * commitment's signatures), and the recipient checks it after opening. The
 * reply key is what a recipient answers to, so it carries a signature of its
 * own: `openSealed` checks only its shape, and a recipient answers to it only
 * once `openSealedOrder` (`./sealedOrder.js`) has checked that signature
 * against the order's counterparty.
 */
export interface SealedMessage {
    /** What the recipient derives the secret from: an X-Wing ciphertext,
     *  2,240 characters of unprefixed lowercase hex. */
    encapsulatedKeyHex: string;
    /** Base64url: 12-byte IV || AES-256-GCM ciphertext of the padded inner JSON. */
    sealedB64: string;
}

/**
 * A reply key as it travels inside a sealed message: the public key the
 * sender asks the answer to be sealed to, and the sender's wallet signature
 * naming that key (`sealedReplyKeyTypedData` in `./auth.js`: EIP-712
 * `HandoffMessage` of kind `SEALED_REPLY_KEY`, whose ceremony is the order
 * hash and whose recipient is the wallet asked to answer).
 */
export interface SealedReplyKey {
    /** In its one spelling (`isCanonicalPublicKey`); no other is accepted. */
    publicKeyHex: string;
    /** The wallet that signed the key. */
    senderAddress: string;
    /** The time the sender signed, in Unix milliseconds. */
    ts: number;
    /** The sender's EIP-712 signature. */
    sig: string;
}

/** What a recipient reads from a sealed message it opened. */
export interface SealedContents {
    payload: string;
    /** The reply key and its signature as sealed, checked for shape only;
     *  absent when the sender asked for no answer. Not to be answered to
     *  before its signature is checked (`openSealedOrder`). */
    reply?: SealedReplyKey;
}

/** The format version inside every sealed message. Version 2 seals the
 *  message's thread id inside (`thread`), so the AES-GCM tag covers it. */
export const SEALED_MESSAGE_VERSION = 2;

/** The smallest padded length of a sealed message's plaintext, in bytes. */
const SEALED_MIN_PADDED_BYTES = 1024;

/** Why a sealed message is refused. `openSealed` gives the first six; the
 *  sealed order (`./sealedOrder.js`) adds `too-large`, `not-an-order` and
 *  `not-a-party`. */
export type SealedOpenRefusal =
    | "cannot-open"
    | "malformed"
    | "wrong-version"
    | "wrong-recipient"
    | "wrong-key"
    | "wrong-thread"
    | "too-large"
    | "not-an-order"
    | "not-a-party";

/** Thrown by `openSealed` with the reason the message was refused. */
export class SealedOpenError extends Error {
    readonly refusal: SealedOpenRefusal;
    constructor(refusal: SealedOpenRefusal) {
        super(`The sealed message was refused: ${refusal}.`);
        this.name = "SealedOpenError";
        this.refusal = refusal;
    }
}

/** `address` in lowercase, the spelling the sealed format names a wallet in.
 *  Throws for a text that is no address. */
export function normalizeAddress(address: string): string {
    if (!isAddressHex(address)) throw new Error(`Not an address: ${address}`);
    return address.toLowerCase();
}

function paddedLength(byteLength: number): number {
    let n = SEALED_MIN_PADDED_BYTES;
    while (n < byteLength) n *= 2;
    return n;
}

/**
 * Seal `payload` to the recipient's published public key. The recipient's
 * address and key are sealed inside, so the recipient refuses a message
 * meant for another wallet or another key. The thread id the message travels
 * on is sealed inside too, so the recipient refuses the sealed bytes moved
 * onto another thread.
 */
export async function sealToKey(params: {
    recipientAddress: string;
    recipientPublicKeyHex: string;
    payload: string;
    /** The thread id the message travels on, chosen before sealing. */
    threadId: string;
    /** The reply key and the sender's signature over it, sealed as given. A
     *  key in any spelling but the canonical one throws, since the signature
     *  covers the spelling it was made over. */
    reply?: SealedReplyKey;
}): Promise<SealedMessage> {
    const recipientKey = params.recipientPublicKeyHex;
    if (!isCanonicalPublicKey(recipientKey)) throw new Error("The recipient's key is not a public key this SDK can seal to.");
    if (typeof params.threadId !== "string" || params.threadId.length === 0) throw new Error("A sealed message needs the thread id it travels on.");
    const inner: Record<string, unknown> = {
        v: SEALED_MESSAGE_VERSION,
        recipient: normalizeAddress(params.recipientAddress),
        recipientKey,
        thread: params.threadId,
        payload: params.payload,
    };
    if (params.reply !== undefined) {
        // A caller without types can hand over null: no reply key, and refused.
        const given = params.reply as SealedReplyKey | null;
        const reply = given && parseReply({ key: given.publicKeyHex, sender: given.senderAddress, ts: given.ts, sig: given.sig });
        if (!reply) throw new Error("The reply key is not a canonical public key with its sender, time and signature.");
        inner.reply = { key: reply.publicKeyHex, sender: reply.senderAddress, ts: reply.ts, sig: reply.sig };
    }
    const json = JSON.stringify(inner);
    const length = new TextEncoder().encode(json).byteLength;
    const padded = json + " ".repeat(paddedLength(length) - length);

    const { encapsulatedKeyHex, secretHex } = secretFor(recipientKey, SEALING_KEY_SCHEME);
    return { encapsulatedKeyHex, sealedB64: await wrapWithSharedSecret(padded, secretHex) };
}

/**
 * Open a message sealed by `sealToKey` with the recipient's private key.
 * Throws `SealedOpenError`: `malformed` when what travels beside the sealed
 * bytes is not an X-Wing ciphertext in its one spelling, `cannot-open` when
 * the private key is malformed, the key is not the one sealed to or a byte was changed (the AES-GCM tag fails), `malformed`
 * when the opened bytes are not the sealed format (a reply key included),
 * `wrong-version` for another version, `wrong-recipient` when the message
 * names another address, `wrong-key` when it names another public key than
 * this private key's, and `wrong-thread` when the thread id sealed inside is
 * not `threadId`, the one the message arrived on.
 */
export async function openSealed(params: {
    sealed: SealedMessage;
    recipientAddress: string;
    recipientPrivateKeyHex: string;
    /** The thread id the message arrived on, outside the seal. */
    threadId: string;
}): Promise<SealedContents> {
    const me = normalizeAddress(params.recipientAddress);
    if (!isEncapsulatedKey(params.sealed.encapsulatedKeyHex)) throw new SealedOpenError("malformed");
    let myKey: string;
    let text: string;
    try {
        myKey = sealingPublicKey(params.recipientPrivateKeyHex);
        const secret = secretFrom(params.sealed.encapsulatedKeyHex, params.recipientPrivateKeyHex, SEALING_KEY_SCHEME);
        text = await unwrapWithSharedSecret(params.sealed.sealedB64, secret);
    } catch {
        throw new SealedOpenError("cannot-open");
    }

    let inner: Record<string, unknown>;
    try {
        const parsed: unknown = JSON.parse(text);
        if (!isPlainRecord(parsed)) throw new Error();
        inner = parsed;
    } catch {
        throw new SealedOpenError("malformed");
    }
    if (inner.v !== SEALED_MESSAGE_VERSION) throw new SealedOpenError("wrong-version");
    if (
        typeof inner.recipient !== "string" || typeof inner.recipientKey !== "string" ||
        typeof inner.thread !== "string" || typeof inner.payload !== "string"
    ) {
        throw new SealedOpenError("malformed");
    }
    if (inner.recipient !== me) throw new SealedOpenError("wrong-recipient");
    if (inner.recipientKey !== myKey) throw new SealedOpenError("wrong-key");
    if (inner.thread !== params.threadId) throw new SealedOpenError("wrong-thread");

    const contents: SealedContents = { payload: inner.payload };
    if (inner.reply !== undefined) {
        const reply = parseReply(inner.reply);
        if (!reply) throw new SealedOpenError("malformed");
        contents.reply = reply;
    }
    return contents;
}

/** A sealed reply as the inner format carries it (`{ key, sender, ts, sig }`),
 *  checked for shape and never rewritten: null when any field is not in its
 *  one spelling. */
function parseReply(value: unknown): SealedReplyKey | null {
    if (!isPlainRecord(value)) return null;
    const r = value;
    if (!isCanonicalPublicKey(r.key)) return null;
    if (!isAddressHex(r.sender)) return null;
    if (typeof r.ts !== "number" || !Number.isSafeInteger(r.ts) || r.ts < 0) return null;
    if (!isBytesHex(r.sig) || r.sig === "0x") return null;
    return { publicKeyHex: r.key, senderAddress: r.sender, ts: r.ts, sig: r.sig };
}

// ── The form an order takes on a carrier ───────────────────────

/** What the sender hands a carrier: the order sealed to the recipient's
 *  published key. No form carries the order unsealed. */
export type CarrierForm = { form: "sealed"; sealed: SealedMessage };

/** Thrown by `prepareForCarrier` when the recipient publishes no sealing key:
 *  the order is not sent, and the recipient must publish its key first. */
export class NoSealingKeyError extends Error {
    readonly recipientAddress: string;
    constructor(recipientAddress: string) {
        super(
            `${recipientAddress} publishes no sealing key, so the order was not sent: ` +
                `it must publish its sealing key in its member profile first.`,
        );
        this.name = "NoSealingKeyError";
        this.recipientAddress = recipientAddress;
    }
}

/** Thrown, in place of `NoSealingKeyError`, when the recipient's profile
 *  names a key its wallet did not sign (`verifyPublishedSealingKey`): no
 *  signature, or one that does not recover to the recipient on this chain.
 *  Nothing is sent. It extends `NoSealingKeyError`, so a caller that holds an
 *  order for want of a key holds it here too; `reason` and the class tell
 *  the two apart. */
export class UnboundSealingKeyError extends NoSealingKeyError {
    readonly reason: UnboundSealingKeyReason;
    constructor(recipientAddress: string, reason: UnboundSealingKeyReason) {
        super(recipientAddress);
        this.message =
            `${recipientAddress} publishes a sealing key its wallet did not sign (${reason}), so the order was not sent: ` +
            `it must publish its sealing key again, signed by its wallet.`;
        this.name = "UnboundSealingKeyError";
        this.reason = reason;
    }
}

/** The public key a read of `recipientAddress`'s published key gave; throws
 *  `NoSealingKeyError` or `UnboundSealingKeyError` when it gave none. */
export function publicKeyOrThrow(read: PublishedSealingKey, recipientAddress: string): string {
    if (read.status === "absent") throw new NoSealingKeyError(recipientAddress);
    if (read.status === "unbound") throw new UnboundSealingKeyError(recipientAddress, read.reason);
    return read.publicKeyHex;
}

/**
 * The form `payload` takes before any carrier holds it: sealed to the
 * recipient's published key, once that key's signature recovers to the
 * recipient on `chainId` (`verifyPublishedSealingKey`). A recipient that
 * publishes none is sent nothing (`NoSealingKeyError`); one whose key its
 * wallet did not sign is sent nothing either (`UnboundSealingKeyError`). No
 * option sends the order unsealed, since it carries the private sets and
 * their blinding values. An order over `MAX_COMMITMENT_PAYLOAD_BYTES` is not
 * sealed: the recipient refuses it (`openSealedOrder`).
 */
export async function prepareForCarrier(params: {
    recipientAddress: string;
    /** The sealing key the recipient's profile publishes, as published
     *  (`MemberSealingKey`); null or absent when it publishes none. */
    recipientKey: PublishedSealingKeyField | null | undefined;
    /** The chain the key's signature is checked under. */
    chainId: number;
    payload: string;
    /** The thread id the sealed message will travel on, sealed inside it
     *  (`sealToKey`). */
    threadId: string;
    reply?: SealedReplyKey;
}): Promise<CarrierForm> {
    const key = await verifyPublishedSealingKey(params.recipientKey, { member: params.recipientAddress, chainId: params.chainId });
    const publicKeyHex = publicKeyOrThrow(key, params.recipientAddress);
    assertOrderWithinLimit(params.payload);
    return {
        form: "sealed",
        sealed: await sealToKey({
            recipientAddress: params.recipientAddress,
            recipientPublicKeyHex: publicKeyHex,
            payload: params.payload,
            threadId: params.threadId,
            reply: params.reply,
        }),
    };
}
