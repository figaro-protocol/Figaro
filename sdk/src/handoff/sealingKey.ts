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

/**
 * The public key an order is sealed to before any carrier holds it
 * (`sealToKey`, `sealOrder` in `@figaro-protocol/sdk/handoff`). The member's
 * tooling makes the keypair for sealing alone and keeps the private half; the
 * profile carries the public half.
 *
 * What binds the key to the wallet: the wallet's own EIP-712 signature over
 * the key, the chain id and the wallet's address (`signature`, over
 * `sealingKeyTypedData` in `./auth.js`). `profileSealingKey` takes a
 * key only when that signature recovers to the member the caller names, so a
 * profile that reached the caller from a lying endpoint, a poisoned event
 * cache or an `https://` host names no key the member did not sign. The
 * signature does not say the profile is the member's latest: a source that
 * serves an older profile of the same member serves a key the member once
 * signed. No contract reads the key.
 */
// lint-allow-duplicate-symbol: the profile's field type; MemberSealingKeyPanel is the frontend panel that publishes one
export interface MemberSealingKey {
    /** The construction the key is sealed to: `SEALING_KEY_SCHEME`. */
    scheme: string;
    /** X-Wing key: 2,432 lowercase hex characters, no `0x`. */
    publicKeyHex: string;
    /** The member's EIP-712 signature over `sealingKeyTypedData` for this key
     *  and chain: 65 bytes as `0x` hex. A key without one is parsed and never
     *  sealed to. */
    signature?: string;
}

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
