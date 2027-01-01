// The hex values the scripts read, an address or a key: their form, and
// whether two are the same. Two are the same when they are equal once both
// are read as text and lowercased, so a checksummed address equals its
// lowercase form. A missing or non-text value is compared by its String(), so
// it answers false where viem's isAddressEqual would throw: the checks that
// call this report a missing value as a failure, never stop on it.

/** `v` is an address by its form: 0x and 40 hex digits, either case. The SDK
 *  declares the same test (`isAddressHex`, `sdk/src/types.ts`) for its callers.
 *  It is not imported here: some of the scripts that use this file run without
 *  a built SDK, and Node does not load types.ts itself, which declares an enum. */
export const isAddressHex = (v) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

/** `v` is 32 bytes of hex in lower case: 0x and 64 digits. */
export const isLowerBytes32Hex = (v) => typeof v === "string" && /^0x[0-9a-f]{64}$/.test(v);

/** `s` read as text and lowercased: the form two hex values are compared and
 *  keyed by. */
export const lower = (s) => String(s).toLowerCase();

/** `a` and `b` are the same hex value, ignoring case. */
export const same = (a, b) => lower(a) === lower(b);
