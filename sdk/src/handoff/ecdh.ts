/**
 * ECDH key agreement + AES-GCM wrapping for the handoff protocol.
 *
 * The 32-byte shared secret is `HKDF-SHA256(senderPubUncompressed ||
 * sharedPointUncompressed)` with no salt and no info — the exact
 * `encapsulate`/`decapsulate` construction of eciesjs@0.5, reproduced here
 * on `@noble/curves` + `@noble/hashes` so the bytes stay identical.
 * Golden-vector-proven:
 * `sdk/tests/fixtures/promotion-golden-vectors.json` was recorded from the
 * eciesjs implementation and this module must keep matching it.
 *
 * DIRECTION MATTERS: the SENDER's public key is folded into the HKDF input,
 * so the two sides call different halves of the pair:
 *   - the SENDER (who will encrypt) derives with own priv + receiver's pub,
 *   - the RECEIVER derives with sender's pub + own priv.
 * Both produce the same 32-byte hex string; the REVERSE pairing produces a
 * DIFFERENT secret. Never call the sender half from both sides expecting
 * symmetry — the two derivations are directional and their secrets will not
 * match; the round-trip test below is what catches exactly this mistake.
 *
 * Hex conventions match the wire protocol: inputs tolerate an optional `0x`
 * prefix; outputs are unprefixed lowercase (a compressed public key is 66
 * hex chars).
 */

import { secp256k1 } from "@noble/curves/secp256k1";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils";
import { isCanonicalPublicKey, SEALING_KEY_SCHEME } from "./sealingKey.js";
import { verifyPublishedSealingKey, type PublishedSealingKeyField, type UnboundSealingKeyReason } from "./auth.js";

function toBytes(hex: string): Uint8Array {
    return hexToBytes(hex.startsWith("0x") ? hex.slice(2) : hex);
}

/** `HKDF-SHA256(senderPub(65B, uncompressed) || sharedPoint(65B, uncompressed))`,
 *  32 bytes out — eciesjs's `getSharedKey` when `info` is absent. A sealed
 *  message passes its own `info`. */
function deriveSharedKey(
    senderPubUncompressed: Uint8Array,
    sharedPoint: Uint8Array,
    info?: Uint8Array,
): string {
    return bytesToHex(
        hkdf(sha256, concatBytes(senderPubUncompressed, sharedPoint), undefined, info, 32),
    );
}

function uncompressPublicKey(pubHex: string): Uint8Array {
    return secp256k1.ProjectivePoint.fromHex(toBytes(pubHex)).toRawBytes(false);
}

function agreeAsSender(myPrivateKeyHex: string, receiverPublicKeyHex: string, info?: Uint8Array): string {
    const priv = toBytes(myPrivateKeyHex);
    const senderPub = secp256k1.getPublicKey(priv, false);
    const sharedPoint = secp256k1.getSharedSecret(priv, toBytes(receiverPublicKeyHex), false);
    return deriveSharedKey(senderPub, sharedPoint, info);
}

function agreeAsReceiver(senderPublicKeyHex: string, myPrivateKeyHex: string, info?: Uint8Array): string {
    const senderPub = uncompressPublicKey(senderPublicKeyHex);
    const sharedPoint = secp256k1.getSharedSecret(
        toBytes(myPrivateKeyHex),
        toBytes(senderPublicKeyHex),
        false,
    );
    return deriveSharedKey(senderPub, sharedPoint, info);
}

/** The SENDER half: own private key + the receiver's public key. */
export function deriveSharedSecretAsSender(
    myPrivateKeyHex: string,
    receiverPublicKeyHex: string,
): string {
    return agreeAsSender(myPrivateKeyHex, receiverPublicKeyHex);
}

/** The RECEIVER half: the sender's public key + own private key. */
export function deriveSharedSecretAsReceiver(
    senderPublicKeyHex: string,
    myPrivateKeyHex: string,
): string {
    return agreeAsReceiver(senderPublicKeyHex, myPrivateKeyHex);
}

// ── Ephemeral keypairs ─────────────────────────────────────────

export interface EphemeralKeypair {
    /** Hex-encoded 32-byte private key (unprefixed). */
    privateKeyHex: string;
    /** Hex-encoded compressed (33-byte) public key (unprefixed). */
    publicKeyHex: string;
}

/** Generate a fresh ephemeral secp256k1 keypair for a single order. */
export function generateOrderKeypair(): EphemeralKeypair {
    const sk = secp256k1.utils.randomPrivateKey();
    return {
        privateKeyHex: bytesToHex(sk),
        publicKeyHex: bytesToHex(secp256k1.getPublicKey(sk, true)),
    };
}

// ── AES-GCM wrapping under the shared secret ───────────────────

/** The unpadded base64url text of `bytes` (RFC 4648 § 5). */
export function b64UrlEncode(bytes: Uint8Array): string {
    if (typeof window === "undefined") {
        return Buffer.from(bytes).toString("base64url");
    }
    let binary = "";
    bytes.forEach((b) => (binary += String.fromCharCode(b)));
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

/** The bytes of an unpadded base64url text (RFC 4648 § 5). */
export function b64UrlDecode(b64: string): Uint8Array {
    if (typeof window === "undefined") {
        return Uint8Array.from(Buffer.from(b64, "base64url"));
    }
    const padded = b64.replace(/-/g, "+").replace(/_/g, "/");
    const pad = padded.length % 4 === 0 ? 0 : 4 - (padded.length % 4);
    const binary = atob(padded + "=".repeat(pad));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/**
 * Encrypt any string payload (an AES key, an addressee block, …) with the
 * ECDH-derived shared secret.
 *
 * Produces a base64url blob: 12-byte IV || AES-256-GCM ciphertext.
 * Safe to transmit over any public channel.
 */
export async function wrapWithSharedSecret(
    keyB64: string,
    sharedSecretHex: string,
): Promise<string> {
    const rawKey = toBytes(sharedSecretHex);
    const aesKey = await crypto.subtle.importKey(
        "raw",
        rawKey.buffer as ArrayBuffer,
        { name: "AES-GCM" },
        false,
        ["encrypt"],
    );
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
    const rawKey = toBytes(sharedSecretHex);
    const aesKey = await crypto.subtle.importKey(
        "raw",
        rawKey.buffer as ArrayBuffer,
        { name: "AES-GCM" },
        false,
        ["decrypt"],
    );
    const combined = b64UrlDecode(wrappedB64);
    const iv = combined.slice(0, 12);
    const ct = combined.slice(12);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ct);
    return new TextDecoder().decode(plain);
}

// ── Sealing to a published key ─────────────────────────────────

/**
 * A message sealed to a recipient's published public key, so a carrier that
 * holds it reads nothing of what it carries.
 *
 * The sender draws a fresh temporary keypair for each message
 * (`generateOrderKeypair`), derives the shared secret with its temporary
 * private key and the recipient's public key (the key agreement of
 * `deriveSharedSecretAsSender`, with the HKDF `info`
 * `figaro:sealed-message:v1`, so a sealing secret is never a secret of the
 * per-order exchange), and encrypts under that secret (`wrapWithSharedSecret`:
 * AES-256-GCM, a random 12-byte IV). The temporary private key is dropped once the message
 * is sealed; only its public half travels, beside the sealed bytes. The
 * HKDF input holds the temporary public key, so a carrier that swaps it
 * derives another secret and the message no longer opens.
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
    /** The sender's temporary public key, compressed (66 hex chars, unprefixed). */
    ephemeralPublicKeyHex: string;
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
    /** Compressed, unprefixed lowercase hex; no other spelling is accepted. */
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

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function normalizeAddress(address: string): string {
    if (!ADDRESS_RE.test(address)) throw new Error(`Not an address: ${address}`);
    return address.toLowerCase();
}

/** A public key as compressed, unprefixed lowercase hex; throws when the
 *  hex is not a point of secp256k1. */
function normalizePublicKey(pubHex: string): string {
    return bytesToHex(secp256k1.ProjectivePoint.fromHex(toBytes(pubHex)).toRawBytes(true));
}

/** The HKDF `info` of a sealed message. The per-order exchange above derives
 *  with no `info`, so a secret of one construction is never the secret of the
 *  other, even when one key serves both. */
const SEALED_MESSAGE_KDF_INFO = new TextEncoder().encode(SEALING_KEY_SCHEME);

const SIGNATURE_RE = /^0x[0-9a-fA-F]+$/;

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
    const recipientKey = normalizePublicKey(params.recipientPublicKeyHex);
    if (typeof params.threadId !== "string" || params.threadId.length === 0) throw new Error("A sealed message needs the thread id it travels on.");
    const inner: Record<string, unknown> = {
        v: SEALED_MESSAGE_VERSION,
        recipient: normalizeAddress(params.recipientAddress),
        recipientKey,
        thread: params.threadId,
        payload: params.payload,
    };
    if (params.reply !== undefined) {
        const reply = parseReply({
            key: params.reply.publicKeyHex,
            sender: params.reply.senderAddress,
            ts: params.reply.ts,
            sig: params.reply.sig,
        });
        if (!reply) throw new Error("The reply key is not a canonical public key with its sender, time and signature.");
        inner.reply = { key: reply.publicKeyHex, sender: reply.senderAddress, ts: reply.ts, sig: reply.sig };
    }
    const json = JSON.stringify(inner);
    const length = new TextEncoder().encode(json).byteLength;
    const padded = json + " ".repeat(paddedLength(length) - length);

    const temporary = generateOrderKeypair();
    const secret = agreeAsSender(temporary.privateKeyHex, recipientKey, SEALED_MESSAGE_KDF_INFO);
    const sealedB64 = await wrapWithSharedSecret(padded, secret);
    return { ephemeralPublicKeyHex: temporary.publicKeyHex, sealedB64 };
}

/**
 * Open a message sealed by `sealToKey` with the recipient's private key.
 * Throws `SealedOpenError`: `malformed` when the temporary key is not
 * compressed, unprefixed lowercase hex, `cannot-open` when the key is not the
 * one sealed to or a byte was changed (the AES-GCM tag fails), `malformed`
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
    const myKey = bytesToHex(secp256k1.getPublicKey(toBytes(params.recipientPrivateKeyHex), true));

    if (!isCanonicalPublicKey(params.sealed.ephemeralPublicKeyHex)) throw new SealedOpenError("malformed");
    let text: string;
    try {
        const secret = agreeAsReceiver(
            params.sealed.ephemeralPublicKeyHex,
            params.recipientPrivateKeyHex,
            SEALED_MESSAGE_KDF_INFO,
        );
        text = await unwrapWithSharedSecret(params.sealed.sealedB64, secret);
    } catch {
        throw new SealedOpenError("cannot-open");
    }

    let inner: Record<string, unknown>;
    try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
        inner = parsed as Record<string, unknown>;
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
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const r = value as Record<string, unknown>;
    if (!isCanonicalPublicKey(r.key)) return null;
    if (typeof r.sender !== "string" || !ADDRESS_RE.test(r.sender)) return null;
    if (typeof r.ts !== "number" || !Number.isSafeInteger(r.ts) || r.ts < 0) return null;
    if (typeof r.sig !== "string" || !SIGNATURE_RE.test(r.sig)) return null;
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

/**
 * The form `payload` takes before any carrier holds it: sealed to the
 * recipient's published key, once that key's signature recovers to the
 * recipient on `chainId` (`verifyPublishedSealingKey`). A recipient that
 * publishes none is sent nothing (`NoSealingKeyError`); one whose key its
 * wallet did not sign is sent nothing either (`UnboundSealingKeyError`). No
 * option sends the order unsealed, since it carries the private sets and
 * their blinding values.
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
    if (key.status === "absent") throw new NoSealingKeyError(params.recipientAddress);
    if (key.status === "unbound") throw new UnboundSealingKeyError(params.recipientAddress, key.reason);
    return {
        form: "sealed",
        sealed: await sealToKey({
            recipientAddress: params.recipientAddress,
            recipientPublicKeyHex: key.publicKeyHex,
            payload: params.payload,
            threadId: params.threadId,
            reply: params.reply,
        }),
    };
}
