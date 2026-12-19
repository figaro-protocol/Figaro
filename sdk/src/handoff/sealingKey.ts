/**
 * The sealing keys a member publishes: the scheme of each kind, and the one
 * spelling of its public key.
 *
 * Two schemes stand side by side. Every key made now is of the second; a key
 * of the first, published or kept before, is still sealed to and still opens
 * what was sealed to it.
 *
 *   - `figaro:sealed-message:v1`: key agreement over secp256k1. A quantum
 *     computer that finds the private key from the public one opens every
 *     message a carrier kept.
 *   - `figaro:sealed-message:v2`: X-Wing (draft-connolly-cfrg-xwing-kem),
 *     which combines X25519 with ML-KEM-768 (FIPS 203). A message stays
 *     sealed while either of the two holds, so it stands against a quantum
 *     computer and, should ML-KEM fail, against today's computers.
 *
 * Kept apart from `./ecdh.js` so the member-profile parser checks a key
 * without reaching the AES-GCM code: this module needs the noble libraries alone.
 */
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";

/** The scheme of a secp256k1 sealing key, the only one before X-Wing. */
export const SECP256K1_SEALING_KEY_SCHEME = "figaro:sealed-message:v1";

/** The scheme a sealing key is made and published under: X-Wing, then
 *  HKDF-SHA256 with this same string as its `info`, then AES-256-GCM. */
export const SEALING_KEY_SCHEME = "figaro:sealed-message:v2";

/** The schemes this SDK seals to and opens. A profile key under another
 *  scheme is one it cannot seal to. */
export type SealingKeyScheme = typeof SECP256K1_SEALING_KEY_SCHEME | typeof SEALING_KEY_SCHEME;

/** secp256k1, compressed: 66 characters of unprefixed lowercase hex. */
const COMPRESSED_KEY_RE = /^0[23][0-9a-f]{64}$/;

/** X-Wing: the ML-KEM-768 key, then the X25519 key. 1,216 bytes, 2,432
 *  characters of unprefixed lowercase hex. */
const XWING_KEY_RE = /^[0-9a-f]{2432}$/;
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
 * The scheme `value` is a public key of, read from its spelling, or null when
 * it is the one spelling of neither: every other spelling of the same key
 * (uncompressed, `0x`-prefixed, upper-case) is null, and so is a string that
 * is no key of either scheme.
 */
export function sealingKeySchemeOf(value: unknown): SealingKeyScheme | null {
    if (typeof value !== "string") return null;
    if (COMPRESSED_KEY_RE.test(value)) {
        try {
            secp256k1.ProjectivePoint.fromHex(value).assertValidity();
            return SECP256K1_SEALING_KEY_SCHEME;
        } catch {
            return null;
        }
    }
    return XWING_KEY_RE.test(value) && isMlKem768Key(hexToBytes(value)) ? SEALING_KEY_SCHEME : null;
}

/**
 * Is `value` a public key in the one spelling the sealed format accepts
 * (`sealingKeySchemeOf`)? A caller refuses any other; it never rewrites it.
 */
export function isCanonicalPublicKey(value: unknown): value is string {
    return sealingKeySchemeOf(value) !== null;
}

/** The public half of a private key under `scheme`, in its one spelling. */
export function sealingPublicKey(privateKeyHex: string, scheme: SealingKeyScheme): string {
    const key = hexToBytes(privateKeyHex);
    return bytesToHex(scheme === SEALING_KEY_SCHEME ? xwing.keygen(key).publicKey : secp256k1.getPublicKey(key, true));
}

/** Thirty-two bytes as unprefixed lowercase hex: a private key's one spelling
 *  under either scheme (a secp256k1 scalar, or an X-Wing seed). */
const PRIVATE_KEY_RE = /^[0-9a-f]{64}$/;

/**
 * Is `(publicKeyHex, privateKeyHex)` a sealing key pair a holder may keep:
 * the public half in its one spelling (`isCanonicalPublicKey`), the private
 * half 32 bytes of unprefixed lowercase hex, and the public half the one the
 * private half derives? A store that keeps a pair checks it here before it
 * writes it and when it reads it back.
 */
export function isSealingKeyPair(publicKeyHex: unknown, privateKeyHex: unknown): boolean {
    const scheme = sealingKeySchemeOf(publicKeyHex);
    if (scheme === null) return false;
    if (typeof privateKeyHex !== "string" || !PRIVATE_KEY_RE.test(privateKeyHex)) return false;
    try {
        return sealingPublicKey(privateKeyHex, scheme) === publicKeyHex;
    } catch {
        return false;
    }
}
