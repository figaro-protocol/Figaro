/**
 * The shape of the hex values the protocol names things by. No runtime import
 * and no enum, so Node runs this file with its types stripped: the scripts
 * read `isAddressHex` from it with no build (`scripts/same-hex.mjs`).
 */
import type { Address, Hex } from "./types.js";

// ── Hex shape predicates (the ONE home for these regexes) ───────────────────

const BYTES32_HEX_RE = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS_HEX_RE = /^0x[0-9a-fA-F]{40}$/;
const BYTES_HEX_RE = /^0x([0-9a-fA-F]{2})*$/;
const HEX_QUANTITY_RE = /^0x[0-9a-fA-F]+$/;

/** True for a 32-byte hex string (`0x` + 64 hex chars) — order hashes,
 *  process ids, content fingerprints, process design hashes. */
export function isBytes32Hex(value: unknown): value is Hex {
    return typeof value === "string" && BYTES32_HEX_RE.test(value);
}

/** True for a 20-byte hex string (`0x` + 40 hex chars) — an EVM address
 *  (shape only; no checksum verification). */
export function isAddressHex(value: unknown): value is Address {
    return typeof value === "string" && ADDRESS_HEX_RE.test(value);
}

/** True for `0x` followed by whole bytes of hex, possibly none: the form of
 *  code, of a call's data and of content. */
export function isBytesHex(value: unknown): value is Hex {
    return typeof value === "string" && BYTES_HEX_RE.test(value);
}

/** True for a quantity as JSON-RPC writes one (a chain id, a block number):
 *  `0x` and one hex digit or more, an odd count included. Bytes are
 *  `isBytesHex`'s. */
export function isHexQuantity(value: unknown): value is Hex {
    return typeof value === "string" && HEX_QUANTITY_RE.test(value);
}
