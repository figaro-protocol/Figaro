/**
 * Bytes and their hex, written by hand and importing nothing: the reference
 * implementations beside the SDK's (`independentMerkle.ts`,
 * `fieldTreeReference.ts`) read these and stay independent of `sdk/src` and
 * of the library it hashes with.
 */

/** The bytes of a hex string, with or without `0x`. Refuses an odd length. */
export function hexToBytes(hex: string): Uint8Array {
    const h = hex.startsWith("0x") ? hex.slice(2) : hex;
    if (h.length % 2 !== 0) throw new Error(`odd hex: ${hex}`);
    const out = new Uint8Array(h.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
    return out;
}

/** `b` as lowercase hex behind `0x`. */
export function bytesToHex(b: Uint8Array): `0x${string}` {
    return `0x${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}

/** The parts, one after another. */
export function concatBytes(...parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}
