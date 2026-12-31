// Whether two hex values, an address or a key, are the same: equal once both
// are read as text and lowercased, so a checksummed address equals its
// lowercase form. A missing or non-text value is compared by its String(), so
// it answers false where viem's isAddressEqual would throw: the checks that
// call this report a missing value as a failure, never stop on it.

/** `s` read as text and lowercased: the form two hex values are compared and
 *  keyed by. */
export const lower = (s) => String(s).toLowerCase();

/** `a` and `b` are the same hex value, ignoring case. */
export const same = (a, b) => lower(a) === lower(b);
