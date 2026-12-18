/**
 * The one spelling of a public key a sealed message names, and the scheme a
 * member profile publishes a sealing key under.
 *
 * Kept apart from `./ecdh.js` so the member-profile parser checks a key
 * without reaching the AES-GCM code: this module needs the noble libraries alone.
 */
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex } from "@noble/hashes/utils";

/** The scheme of a published sealing key: the construction `sealToKey`
 *  seals with (secp256k1 key agreement, HKDF-SHA256 with this same string as
 *  its `info`, AES-256-GCM). A profile key under another scheme is one this
 *  SDK cannot seal to. */
export const SEALING_KEY_SCHEME = "figaro:sealed-message:v1";

/** Compressed, unprefixed, lowercase hex: 66 characters. */
const COMPRESSED_KEY_RE = /^0[23][0-9a-f]{64}$/;

/**
 * Is `value` a public key in the one spelling the sealed format accepts: a
 * point of secp256k1, compressed, unprefixed lowercase hex? Every other
 * spelling of the same point (uncompressed, `0x`-prefixed, upper-case) is
 * false, and so is any string that is not a point of the curve. A caller
 * refuses such a key; it never rewrites it.
 */
export function isCanonicalPublicKey(value: unknown): value is string {
    if (typeof value !== "string" || !COMPRESSED_KEY_RE.test(value)) return false;
    try {
        secp256k1.ProjectivePoint.fromHex(value).assertValidity();
        return true;
    } catch {
        return false;
    }
}

/** Thirty-two bytes as unprefixed lowercase hex: a private key's one spelling. */
const PRIVATE_KEY_RE = /^[0-9a-f]{64}$/;

/**
 * Is `(publicKeyHex, privateKeyHex)` a sealing key pair a holder may keep:
 * the public half in its one spelling (`isCanonicalPublicKey`), the private
 * half 32 bytes of unprefixed lowercase hex, and the public half the one the
 * private half derives? A store that keeps a pair checks it here before it
 * writes it and when it reads it back.
 */
export function isSealingKeyPair(publicKeyHex: unknown, privateKeyHex: unknown): boolean {
    if (!isCanonicalPublicKey(publicKeyHex)) return false;
    if (typeof privateKeyHex !== "string" || !PRIVATE_KEY_RE.test(privateKeyHex)) return false;
    try {
        const derived = secp256k1.getPublicKey(privateKeyHex, true);
        return bytesToHex(derived) === publicKeyHex;
    } catch {
        return false;
    }
}
