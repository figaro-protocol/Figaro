// The hex values the scripts read, an address or a key: their form, and
// whether two are the same. Two are the same when they are equal once both
// are read as text and lowercased, so a checksummed address equals its
// lowercase form. A missing value (undefined or null) equals nothing, itself
// included, as the SDK's hexEqual answers; a non-text value is compared by
// its String(). Neither throws, as viem's isAddressEqual would: the checks
// that call this report a missing value as a failure, never stop on it.

/** `v` is an address by its form: 0x and 40 hex digits, either case. The
 *  SDK's predicate, read from its source, which Node runs as it stands. */
export { isAddressHex } from "../sdk/src/hexShape.ts";

/** `v` is 32 bytes of hex in lower case: 0x and 64 digits. */
export const isLowerBytes32Hex = (v) => typeof v === "string" && /^0x[0-9a-f]{64}$/.test(v);

/** `s` read as text and lowercased: the form two hex values are compared and
 *  keyed by. */
export const lower = (s) => String(s).toLowerCase();

/** `a` and `b` are the same hex value, ignoring case. False when either is
 *  missing. */
export const same = (a, b) => a !== undefined && a !== null && b !== undefined && b !== null && lower(a) === lower(b);
