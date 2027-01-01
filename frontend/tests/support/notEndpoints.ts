/** Strings no endpoint setting takes, the relay's included: another scheme, a
 *  scheme not written `http://` or `https://`, no host, and no URL at all. */
export const NOT_ENDPOINTS = ["javascript:alert(1)", "HTTP://relay.test", "http:relay.test", "https://", "http://a b", "relay.test"];
