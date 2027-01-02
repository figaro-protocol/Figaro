/**
 * safeJson — the JSON readers for content from IPFS, a registry endpoint or
 * any other network source, hardened against prototype pollution. They stand
 * in the SDK (`sdk/src/safeJson.ts`), whose publishers and envelopes read
 * through them too; the site's modules take them from here, the module the
 * ESLint rule on `.json()` names.
 *
 *   const data = safeJsonParse<MyType>(text);
 *   const data = await safeJsonFromResponse<MyType>(await fetch(url));
 *
 * Both return `null` on failure (a parse error, a response that is not OK), so
 * a caller branches with no try/catch. They check no shape: a caller that
 * needs typed fields still validates them. A caller that needs the parse error
 * itself passes the reviver: `JSON.parse(json, strippingReviver)`.
 */

export { safeJsonFromResponse, safeJsonParse, strippingReviver, type SafeJsonResponse } from "@figaro-protocol/sdk";
