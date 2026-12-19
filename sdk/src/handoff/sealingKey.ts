/**
 * The sealing key a member publishes: its scheme, and the one spelling of its
 * public key.
 *
 * The key is an X-Wing key (draft-connolly-cfrg-xwing-kem), which combines
 * X25519 with ML-KEM-768 (FIPS 203). A message stays sealed while either of
 * the two holds: ML-KEM is made to hold against a quantum computer, and
 * X25519 holds against today's computers should ML-KEM fail.
 *
 * Kept apart from `./ecdh.js` so the member-profile parser checks a key
 * without reaching the AES-GCM code: this module needs the noble libraries alone.
 */
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";

/** The scheme of a published sealing key: the construction `sealToKey`
 *  seals with (X-Wing, HKDF-SHA256 with this same string as its `info`,
 *  AES-256-GCM). A profile key under another scheme is one this SDK cannot
 *  seal to. */
export const SEALING_KEY_SCHEME = "figaro:sealed-message:v1";

/** The ML-KEM-768 key, then the X25519 key: 1,216 bytes, 2,432 characters of
 *  unprefixed lowercase hex. */
const PUBLIC_KEY_RE = /^[0-9a-f]{2432}$/;
const ML_KEM_768_KEY_BYTES = 1184;
const ML_KEM_768_SEED_BYTES = 32;
const ML_KEM_Q = 3329;

/** The check FIPS 203 (§ 7.2) asks for before a key is used: each 12-bit
 *  coefficient is below q, so the key has one spelling. */
function isMlKem768Key(key: Uint8Array): boolean {
    for (let i = 0; i < ML_KEM_768_KEY_BYTES - ML_KEM_768_SEED_BYTES; i += 3) {
        const low = key[i] | ((key[i + 1] & 0x0f) << 8);
        const high = (key[i + 1] >> 4) | (key[i + 2] << 4);
        if (low >= ML_KEM_Q || high >= ML_KEM_Q) return false;
    }
    return true;
}

/**
 * Is `value` a public key in the one spelling the sealed format accepts: an
 * X-Wing key in unprefixed lowercase hex? Any other spelling of it is false,
 * and so is any string that is no such key. A caller refuses such a key; it
 * never rewrites it.
 */
export function isCanonicalPublicKey(value: unknown): value is string {
    return typeof value === "string" && PUBLIC_KEY_RE.test(value) && isMlKem768Key(hexToBytes(value));
}

/** The public half of a private key, in its one spelling. */
export function sealingPublicKey(privateKeyHex: string): string {
    return bytesToHex(xwing.keygen(hexToBytes(privateKeyHex)).publicKey);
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
    return sealingPublicKey(privateKeyHex) === publicKeyHex;
}
