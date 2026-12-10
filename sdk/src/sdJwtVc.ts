/**
 * A presentation verifier for SD-JWT VC, written against three documents:
 *   - RFC 9901, "Selective Disclosure for JSON Web Tokens" (SD-JWT), a
 *     Standards Track RFC;
 *   - "SD-JWT-based Verifiable Digital Credentials (SD-JWT VC)",
 *     draft-ietf-oauth-sd-jwt-vc-28, an Internet-Draft, not an RFC;
 *   - OpenID for Verifiable Presentations 1.0, § 6 and § 7 (the Digital
 *     Credentials Query Language and the claims path pointer) and § B.3
 *     (the format `dc+sd-jwt`).
 *
 * SD-JWT VC is SELECTIVE DISCLOSURE, NOT ZERO KNOWLEDGE. The counterparty
 * sees the issuer's whole signed JWT as it was issued, so an issuer and a
 * verifier, or two verifiers, can link presentations of one credential. A
 * request that names this standard asks for that much disclosure.
 *
 * The SDK does not register it. A builder that wants its tool to check this
 * standard registers it under the standard string its requests name:
 *
 *     registerPresentationVerifier(SD_JWT_VC_STANDARD, verifySdJwtVcPresentation);
 *
 * or, with the issuer keys its tool holds by its own means:
 *
 *     registerPresentationVerifier(SD_JWT_VC_STANDARD, sdJwtVcVerifier({ issuerKeys }));
 *
 * Where the issuer's key comes from. Never from the presentation: the
 * holder's `issuerMaterial` is not read, since a key the holder supplies
 * proves nothing about the issuer. The key is the reader's: from the
 * `issuerKeys` resolver the builder passes, or, when it passes none, from
 * the issuer's JWT VC Issuer Metadata (SD-JWT VC § 4) read through the
 * check's own `fetchJson`. The SDK fetches nothing by itself and bundles no
 * issuer. When the tool cannot obtain the issuer's keys (no `iss`, an `iss`
 * the metadata rule does not take, a document it cannot read or that does
 * not conform, a resolver that knows no key), the outcome is unchecked.
 * When it obtains them and no key it obtained verifies the issuer JWT, the
 * presentation does not verify.
 *
 * What a presentation must hold to verify, in the order checked:
 *   1. the compact form `<issuer JWT>~<disclosure>~...~<KB-JWT>` with a Key
 *      Binding JWT, since the order binding lives there (RFC 9901 § 4);
 *   2. a Key Binding JWT of `typ` `kb+jwt`, whose `nonce` is exactly the
 *      order's challenge, whose `aud` is exactly the audience
 *      `eip155:<chainId>:<contract>`, with an `iat`, and whose `sd_hash` is
 *      the digest of everything before it, its last `~` included;
 *   3. an issuer JWT of `typ` `dc+sd-jwt`, signed under a key of the issuer
 *      its `iss` names, obtained as above;
 *   4. disclosures each referenced exactly once, no digest twice, none that
 *      names `_sd` or `...`, a claim already present, or a claim SD-JWT VC
 *      keeps out of disclosures (`iss`, `nbf`, `exp`, `cnf`, `vct`,
 *      `vct#integrity`, `aka_vcts`, `status`, and their subclaims);
 *   5. `vct` a string; `exp` and `nbf` of the processed payload against
 *      `now`;
 *   6. the KB-JWT signed by the holder key the credential binds in
 *      `cnf.jwk`;
 *   7. the request's `query`, read as a DCQL Credential Query of format
 *      `dc+sd-jwt`: the credential's `vct`, or one of its `aka_vcts`, is in
 *      `meta.vct_values`, and its `claims`, with `claim_sets` when given,
 *      are answered by the processed payload.
 * No signature is trusted before it verifies: before the issuer signature
 * holds, the payload is read only for `iss`, to find the issuer's keys.
 *
 * What gives unchecked, never a pass: a signature algorithm other than ES256
 * or EdDSA over Ed25519 (`none` and the symmetric HS algorithms do not
 * verify); an `_sd_alg` other than `sha-256`; a holder key bound by a `cnf`
 * method other than `jwk`; the `typ` `vc+sd-jwt` of earlier SD-JWT VC drafts,
 * which draft 28 does not name; a query this verifier does not read (another format, a
 * `trusted_authorities` constraint, a DCQL query of more than one credential
 * or with `credential_sets`); a request that asks for a status time.
 *
 * What a verified outcome shows: the presentation verifies under SD-JWT VC
 * against the stated request, for this order's challenge and audience,
 * under a key the reader obtained for the issuer `iss` names. It does not
 * show that the credential's subject is the wallet's holder, that the
 * issuer checked the facts it signed, or anything about revocation.
 */

import { p256 } from "@noble/curves/p256";
import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha2";
import { utf8ToBytes } from "@noble/hashes/utils";
import { b64UrlDecode, b64UrlEncode } from "./handoff/ecdh.js";
import { strippedKeyPath } from "./safeJson.js";
import { isPlainRecord } from "./types.js";
import type { PresentationCheckInput, PresentationVerifier, PresentationVerifierResult } from "./presentation.js";

/** A standard name builders may register this verifier under. The registry
 *  reads whatever string a request names; this is one such string. */
export const SD_JWT_VC_STANDARD = "ietf-sd-jwt-vc";

/** The `typ` of an SD-JWT VC's issuer JWT (SD-JWT VC § 2.2.1), which is also
 *  the DCQL format identifier of SD-JWT VC (OpenID4VP § B.3.1). */
export const SD_JWT_VC_FORMAT = "dc+sd-jwt";

/** A failure this verifier cannot decide: the outcome is then unchecked. */
class Unchecked extends Error {}

const B64URL = /^[A-Za-z0-9_-]+$/;

/** The bytes of a base64url segment, refused unless it is the canonical
 *  unpadded form (RFC 9901 § 4, its ABNF; RFC 7515 § 2). */
function decodeSegment(segment: string, what: string): Uint8Array {
    if (!B64URL.test(segment) || segment.length % 4 === 1) throw new Error(`${what} is not base64url`);
    const bytes = b64UrlDecode(segment);
    if (b64UrlEncode(bytes) !== segment) throw new Error(`${what} is not canonical base64url`);
    return bytes;
}

function decodeJson(segment: string, what: string): unknown {
    let text: string;
    try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(decodeSegment(segment, what));
    } catch (err) {
        throw err instanceof Error && err.message.startsWith(what) ? err : new Error(`${what} is not UTF-8`);
    }
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new Error(`${what} is not JSON`);
    }
    const hostile = strippedKeyPath(value);
    if (hostile !== null) throw new Unchecked(`${what} carries the key ${hostile}, which this verifier does not read`);
    return value;
}

/** The base64url SHA-256 digest of the US-ASCII bytes of `text` (RFC 9901
 *  § 4.2.3 for a disclosure, § 4.3.1 for `sd_hash`). */
export function sdJwtDigest(text: string): string {
    return b64UrlEncode(sha256(utf8ToBytes(text)));
}

/** A compact JWS, split and decoded. */
export interface CompactJws {
    header: Record<string, unknown>;
    payload: Record<string, unknown>;
    signingInput: string;
    signature: Uint8Array;
}

/** A compact JWS of exactly three canonical base64url segments whose header
 *  and payload are JSON objects. */
export function readCompactJws(text: string, what: string): CompactJws {
    const parts = text.split(".");
    if (parts.length !== 3) throw new Error(`${what} is not a compact JWS`);
    const header = decodeJson(parts[0]!, `${what}'s header`);
    const payload = decodeJson(parts[1]!, `${what}'s payload`);
    if (!isPlainRecord(header) || !isPlainRecord(payload)) throw new Error(`${what}'s header and payload are not JSON objects`);
    // RFC 7515 § 4.1.11: a critical extension the recipient does not
    // understand makes the JWS invalid, and this verifier understands none.
    if (header.crit !== undefined) throw new Error(`${what} names critical header parameters this verifier does not understand`);
    return { header, payload, signingInput: `${parts[0]}.${parts[1]}`, signature: decodeSegment(parts[2]!, `${what}'s signature`) };
}

/** The algorithm policy: `none` and the symmetric HS algorithms never
 *  verify (RFC 9901 § 4.1, § 4.3, § 7.1 step 2a, § 7.3 step 5b; RFC 8725
 *  § 3.1 and § 3.2); ES256 and EdDSA are checked; any other is unchecked. */
function checkAlg(alg: unknown, what: string): "ES256" | "EdDSA" {
    if (alg === "none") throw new Error(`${what} is unsigned (alg none)`);
    if (typeof alg !== "string" || alg.length === 0) throw new Error(`${what} names no alg`);
    if (/^HS\d+$/.test(alg)) throw new Error(`${what} is signed with ${alg}, a shared-secret MAC, which proves nothing about who signed`);
    if (alg !== "ES256" && alg !== "EdDSA") throw new Unchecked(`${what} is signed with ${JSON.stringify(alg)}, which this verifier does not check`);
    return alg;
}

/** Whether `jws` carries a signature of `jwk` over its signing input. A key
 *  of another type or curve than the algorithm's verifies nothing. ES256 is
 *  the 64-octet R || S of RFC 7518 § 3.4; EdDSA is Ed25519 of RFC 8037 § 3.1. */
export function jwsVerifies(jws: CompactJws, jwk: Record<string, unknown>, what: string): boolean {
    const alg = checkAlg(jws.header.alg, what);
    const message = utf8ToBytes(jws.signingInput);
    if (alg === "ES256") {
        if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") return false;
        let x: Uint8Array, y: Uint8Array;
        try {
            x = decodeSegment(jwk.x, "the key's x");
            y = decodeSegment(jwk.y, "the key's y");
        } catch {
            return false;
        }
        if (x.length !== 32 || y.length !== 32 || jws.signature.length !== 64) return false;
        try {
            return p256.verify(jws.signature, message, new Uint8Array([4, ...x, ...y]), { prehash: true, lowS: false, format: "compact" });
        } catch {
            return false;
        }
    }
    if (jwk.kty !== "OKP" || typeof jwk.x !== "string") return false;
    if (jwk.crv !== "Ed25519") {
        if (jwk.crv === "Ed448") throw new Unchecked(`${what} is signed EdDSA over Ed448, which this verifier does not check`);
        return false;
    }
    try {
        const x = decodeSegment(jwk.x, "the key's x");
        return x.length === 32 && jws.signature.length === 64 && ed25519.verify(jws.signature, message, x);
    } catch {
        return false;
    }
}

/** The claims SD-JWT VC § 2.2.2.3 keeps out of disclosures, subclaims included. */
const UNDISCLOSABLE: ReadonlySet<string> = new Set(["iss", "nbf", "exp", "cnf", "vct", "vct#integrity", "aka_vcts", "status"]);

function put(out: Record<string, unknown>, name: string, value: unknown): void {
    Object.defineProperty(out, name, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * The Processed SD-JWT Payload of RFC 9901 § 7.1 step 3 to step 5: the
 * issuer JWT's payload with each disclosure put in place of its digest,
 * every `_sd` and `_sd_alg` removed, and each array element whose digest no
 * disclosure answers removed. Throws when a digest is met twice, a
 * disclosure is referenced by no digest, a disclosure has the wrong shape
 * for where its digest stands, names `_sd` or `...` or a claim already
 * present, or when `_sd`, `...` or `_sd_alg` stand where § 4.1 forbids.
 * `undisclosable`, when given, names top-level claims that no disclosure may
 * carry or reach into.
 */
export function processedSdJwtPayload(
    payload: Record<string, unknown>,
    disclosures: readonly string[],
    undisclosable: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
    const byDigest = new Map<string, unknown[]>();
    for (const d of disclosures) {
        const parsed = decodeJson(d, "a disclosure");
        if (!Array.isArray(parsed) || (parsed.length !== 2 && parsed.length !== 3) || typeof parsed[0] !== "string") {
            throw new Error("a disclosure is an array of a salt and a value, or of a salt, a name and a value");
        }
        const digest = sdJwtDigest(d);
        if (byDigest.has(digest)) throw new Error("a disclosure is given twice");
        byDigest.set(digest, parsed);
    }
    const met = new Set<string>();
    const used = new Set<string>();
    const take = (digest: unknown): unknown[] | undefined => {
        if (typeof digest !== "string") throw new Error("a digest is a string");
        // § 7.1 step 4: a digest met twice, a decoy's included, is refused.
        if (met.has(digest)) throw new Error("a digest is met twice in the credential");
        met.add(digest);
        const found = byDigest.get(digest);
        if (found !== undefined) used.add(digest);
        return found;
    };
    const walk = (value: unknown, top: boolean, sealed: boolean): unknown => {
        if (Array.isArray(value)) {
            const out: unknown[] = [];
            for (const item of value) {
                if (isPlainRecord(item) && Object.prototype.hasOwnProperty.call(item, "...")) {
                    if (Object.keys(item).length !== 1) throw new Error("an array element's digest object carries another key beside ...");
                    const found = take(item["..."]);
                    if (found === undefined) continue; // § 7.1 step 3d
                    if (found.length !== 2) throw new Error("an array element's disclosure is not a salt and a value");
                    if (sealed) throw new Error("a disclosure reaches into a claim SD-JWT VC keeps out of disclosures");
                    out.push(walk(found[1], false, sealed));
                } else {
                    out.push(walk(item, false, sealed));
                }
            }
            return out;
        }
        if (!isPlainRecord(value)) return value;
        if (Object.prototype.hasOwnProperty.call(value, "...")) throw new Error("the key ... stands outside an array element's digest");
        if (!top && Object.prototype.hasOwnProperty.call(value, "_sd_alg")) throw new Error("_sd_alg stands below the top level");
        const out: Record<string, unknown> = {};
        for (const [key, child] of Object.entries(value)) {
            if (key === "_sd" || (top && key === "_sd_alg")) continue;
            put(out, key, walk(child, false, sealed || (top && undisclosable.has(key))));
        }
        if (Object.prototype.hasOwnProperty.call(value, "_sd")) {
            const digests = value._sd;
            if (!Array.isArray(digests)) throw new Error("_sd is not an array of digests");
            for (const digest of digests) {
                const found = take(digest);
                if (found === undefined) continue;
                if (found.length !== 3) throw new Error("an object property's disclosure is not a salt, a name and a value");
                const name = found[1];
                if (typeof name !== "string" || name === "_sd" || name === "..." || Object.prototype.hasOwnProperty.call(out, name)) {
                    throw new Error(`a disclosure names the claim ${JSON.stringify(name)}, which it may not`);
                }
                if (sealed || (top && undisclosable.has(name))) throw new Error(`a disclosure carries ${JSON.stringify(name)}, which SD-JWT VC keeps out of disclosures`);
                put(out, name, walk(found[2], false, sealed));
            }
        }
        return out;
    };
    const claims = walk(payload, true, false) as Record<string, unknown>;
    if (used.size !== byDigest.size) throw new Error("a disclosure is referenced by no digest of the credential"); // § 7.1 step 5
    return claims;
}

/** The value of a JWK set: its keys, refused unless it is `{ keys: [...] }`. */
function keysOf(set: unknown, where: string): Record<string, unknown>[] {
    if (!isPlainRecord(set) || !Array.isArray(set.keys)) throw new Unchecked(`${where} is not a JWK set`);
    return set.keys.filter(isPlainRecord).filter((k) => k.use === undefined || k.use === "sig");
}

/** The URL of the JWT VC Issuer Metadata for `iss` (SD-JWT VC § 4): an https
 *  URL with no query, fragment, user or dot-segment, its terminating `/`
 *  removed, with `/.well-known/jwt-vc-issuer` between host and path. */
function issuerMetadataUrl(iss: string): string {
    const m = /^https:\/\/([^/?#@]+)(\/[^?#]*)?$/.exec(iss);
    if (!m) throw new Unchecked(`the issuer ${JSON.stringify(iss)} is not an https URL the issuer-metadata rule takes`);
    const path = m[2] ?? "";
    if (path.split("/").some((s) => { const d = s.toLowerCase().replace(/%2e/g, "."); return d === "." || d === ".."; })) {
        throw new Unchecked(`the issuer ${JSON.stringify(iss)} carries a dot-segment`);
    }
    let origin: string;
    try {
        origin = new URL(`https://${m[1]}`).origin;
    } catch {
        throw new Unchecked(`the issuer ${JSON.stringify(iss)} is not an https URL the issuer-metadata rule takes`);
    }
    return `${origin}/.well-known/jwt-vc-issuer${path.replace(/\/+$/, "")}`;
}

/** The issuer's keys from its JWT VC Issuer Metadata, read through `fetchJson`. */
async function keysFromIssuerMetadata(iss: string, fetchJson: (uri: string) => Promise<unknown>): Promise<Record<string, unknown>[]> {
    const url = issuerMetadataUrl(iss);
    let meta: unknown;
    try {
        meta = await fetchJson(url);
    } catch {
        throw new Unchecked(`the issuer metadata at ${url} could not be read`);
    }
    // § 4.3: metadata whose issuer is not identical to iss is not used.
    if (!isPlainRecord(meta) || meta.issuer !== iss) throw new Unchecked(`the issuer metadata at ${url} does not name the issuer ${JSON.stringify(iss)}`);
    const inline = meta.jwks !== undefined, byUri = meta.jwks_uri !== undefined;
    if (inline === byUri) throw new Unchecked(`the issuer metadata at ${url} carries neither or both of jwks and jwks_uri`);
    if (inline) return keysOf(meta.jwks, `the jwks of the issuer metadata at ${url}`);
    if (typeof meta.jwks_uri !== "string" || !meta.jwks_uri.startsWith("https://")) throw new Unchecked(`the issuer metadata at ${url} names a jwks_uri that is not an https URL`);
    let set: unknown;
    try {
        set = await fetchJson(meta.jwks_uri);
    } catch {
        throw new Unchecked(`the issuer's key set at ${meta.jwks_uri} could not be read`);
    }
    return keysOf(set, `the issuer's key set at ${meta.jwks_uri}`);
}

/** What a builder may pass to `sdJwtVcVerifier`. */
export interface SdJwtVcVerifierOptions {
    /**
     * The public keys of the issuer `iss` names, by the reader's own means
     * (a trust list it holds, a resolver it runs), as a JWK set `{ keys }`;
     * `undefined` when it knows none. When absent, the keys are read from the
     * issuer's JWT VC Issuer Metadata through the check's `fetchJson`.
     */
    issuerKeys?: (issuer: string) => Promise<unknown>;
}

function credentialQueryOf(query: unknown): Record<string, unknown> {
    if (!isPlainRecord(query)) throw new Unchecked("the request's query is not a DCQL credential query");
    if (query.credentials === undefined) return query;
    // A whole DCQL query: read only when it holds one credential query.
    if (query.credential_sets !== undefined || !Array.isArray(query.credentials) || query.credentials.length !== 1 || !isPlainRecord(query.credentials[0])) {
        throw new Unchecked("the request's DCQL query asks for other than one credential, which this verifier does not read");
    }
    return query.credentials[0];
}

/** OpenID4VP § 7.1.1 over the processed payload: the selected elements, or
 *  `undefined` where processing aborts with an error or selects nothing. */
function selectClaims(claims: Record<string, unknown>, path: readonly (string | number | null)[]): unknown[] | undefined {
    let selected: unknown[] = [claims];
    for (const step of path) {
        const next: unknown[] = [];
        for (const value of selected) {
            if (typeof step === "string") {
                if (!isPlainRecord(value)) return undefined;
                if (Object.prototype.hasOwnProperty.call(value, step)) next.push(value[step]);
            } else {
                if (!Array.isArray(value)) return undefined;
                if (step === null) next.push(...value);
                else if (step < value.length) next.push(value[step]);
            }
        }
        if (next.length === 0) return undefined;
        selected = next;
    }
    return selected;
}

const isPathStep = (s: unknown): s is string | number | null =>
    s === null || typeof s === "string" || (typeof s === "number" && Number.isSafeInteger(s) && s >= 0);
const isMatchValue = (v: unknown): v is string | number | boolean =>
    typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isSafeInteger(v));

/** The request's query, read as a DCQL Credential Query of format
 *  `dc+sd-jwt` (OpenID4VP § 6.1, § 6.3, § 6.4.1, § B.3.5). Throws when the
 *  processed payload does not answer it, and `Unchecked` when the query is
 *  not one this verifier reads. Unknown properties are ignored (§ 6). */
function answerQuery(query: unknown, claims: Record<string, unknown>): void {
    const q = credentialQueryOf(query);
    if (q.format !== SD_JWT_VC_FORMAT) throw new Unchecked(`the credential query's format ${JSON.stringify(q.format)} is not ${SD_JWT_VC_FORMAT}`);
    if (q.trusted_authorities !== undefined) throw new Unchecked("the credential query names trusted_authorities, which this verifier does not check");
    const meta = q.meta;
    if (!isPlainRecord(meta) || !Array.isArray(meta.vct_values) || meta.vct_values.length === 0 || !meta.vct_values.every((v) => typeof v === "string")) {
        throw new Unchecked("the credential query carries no meta.vct_values, a non-empty array of strings");
    }
    // SD-JWT VC § 2.2.2.2: a credential is of its vct type and of each aka_vcts type.
    const aka = claims.aka_vcts;
    if (aka !== undefined && (!Array.isArray(aka) || aka.length === 0 || !aka.every((v) => typeof v === "string"))) {
        throw new Error("the credential's aka_vcts is not a non-empty array of strings");
    }
    const types = [claims.vct, ...((aka as string[] | undefined) ?? [])];
    const vctValues = meta.vct_values as unknown[];
    if (!types.some((t) => vctValues.includes(t))) throw new Error(`the credential's type ${JSON.stringify(claims.vct)} is not one the query names`);

    const wanted = q.claims;
    if (wanted === undefined) {
        if (q.claim_sets !== undefined) throw new Unchecked("the credential query carries claim_sets with no claims");
        return;
    }
    if (!Array.isArray(wanted) || wanted.length === 0) throw new Unchecked("the credential query's claims is not a non-empty array");
    const answered = new Map<string, boolean>();
    const results: { path: unknown; ok: boolean }[] = [];
    for (const claim of wanted) {
        if (!isPlainRecord(claim) || !Array.isArray(claim.path) || claim.path.length === 0 || !claim.path.every(isPathStep)) {
            throw new Unchecked("a claim of the query carries no claims path pointer of strings, nulls and non-negative integers");
        }
        const values = claim.values;
        if (values !== undefined && (!Array.isArray(values) || values.length === 0 || !values.every(isMatchValue))) {
            throw new Unchecked("a claim's values is not a non-empty array of strings, integers and booleans");
        }
        const selected = selectClaims(claims, claim.path);
        // § 6.3: type and value both match exactly.
        const ok = selected !== undefined && (values === undefined || selected.some((v) => (values as unknown[]).some((w) => typeof w === typeof v && w === v)));
        if (claim.id !== undefined) {
            if (typeof claim.id !== "string" || answered.has(claim.id)) throw new Unchecked("a claim's id is not a string unique among the claims");
            answered.set(claim.id, ok);
        }
        results.push({ path: claim.path, ok });
    }
    const sets = q.claim_sets;
    if (sets === undefined) {
        const missed = results.find((r) => !r.ok);
        if (missed) throw new Error(`the presentation answers no claim at ${JSON.stringify(missed.path)} with a value the query accepts`);
        return;
    }
    if (!Array.isArray(sets) || sets.length === 0 || !sets.every((s) => Array.isArray(s) && s.length > 0 && s.every((id) => typeof id === "string" && answered.has(id)))) {
        throw new Unchecked("the credential query's claim_sets does not name its claims by id");
    }
    if (!(sets as string[][]).some((s) => s.every((id) => answered.get(id)))) throw new Error("the presentation answers none of the query's claim sets");
}

function checkTimes(payload: Record<string, unknown>, now: number | undefined, what: string): void {
    for (const [claim, late] of [["exp", true], ["nbf", false]] as const) {
        const at = payload[claim];
        if (at === undefined) continue;
        if (typeof at !== "number" || !Number.isFinite(at)) throw new Error(`${what}'s ${claim} is not a number`);
        if (now === undefined) throw new Unchecked(`${what} states ${claim}, and no time of check was given`);
        // RFC 7519 § 4.1.4 and § 4.1.5.
        if (late ? now >= at : now < at) throw new Error(`the time of the check is ${late ? `at or past ${what}'s exp` : `before ${what}'s nbf`}`);
    }
}

async function verify(input: PresentationCheckInput, options: SdJwtVcVerifierOptions): Promise<PresentationVerifierResult> {
    const text = input.presentation.presentation;
    if (typeof text !== "string") throw new Error("an SD-JWT presentation is a string");
    const parts = text.split("~");
    if (parts.length < 2) throw new Error("the presentation is not an SD-JWT");
    const kbText = parts[parts.length - 1]!;
    // RFC 9901 § 7.3 step 2: Key Binding is required here, since the order binding is in it.
    if (kbText.length === 0) throw new Error("the presentation carries no Key Binding JWT, so it is bound to no challenge");
    const disclosures = parts.slice(1, -1);
    if (disclosures.some((d) => d.length === 0)) throw new Error("the presentation holds an empty disclosure");

    const issued = readCompactJws(parts[0]!, "the issuer JWT");
    checkAlg(issued.header.alg, "the issuer JWT");
    if (issued.header.typ === "vc+sd-jwt") throw new Unchecked("the issuer JWT's typ is vc+sd-jwt, of earlier SD-JWT VC drafts, which this verifier does not read");
    if (issued.header.typ !== SD_JWT_VC_FORMAT) throw new Error(`the issuer JWT's typ ${JSON.stringify(issued.header.typ)} is not ${SD_JWT_VC_FORMAT}`);

    // The order binding, which needs no trust in either signer to refuse.
    const kb = readCompactJws(kbText, "the Key Binding JWT");
    checkAlg(kb.header.alg, "the Key Binding JWT");
    if (kb.header.typ !== "kb+jwt") throw new Error("the Key Binding JWT's typ is not kb+jwt");
    if (typeof kb.payload.nonce !== "string" || kb.payload.nonce !== input.challenge) throw new Error("the Key Binding JWT's nonce is not this order's challenge");
    if (typeof kb.payload.aud !== "string" || kb.payload.aud !== input.audience) throw new Error("the Key Binding JWT's aud is not this order's audience");
    if (typeof kb.payload.iat !== "number" || !Number.isFinite(kb.payload.iat)) throw new Error("the Key Binding JWT carries no iat");
    if (kb.payload.sd_hash !== sdJwtDigest(text.slice(0, text.length - kbText.length))) {
        throw new Error("the Key Binding JWT's sd_hash is not the digest of the presentation it closes");
    }

    // The issuer's signature, under keys the reader obtains for iss.
    const iss = issued.payload.iss;
    if (typeof iss !== "string" || iss.length === 0) throw new Unchecked("the issuer JWT names no iss, and this verifier reads the issuer from iss alone");
    let keys: Record<string, unknown>[];
    if (options.issuerKeys) {
        let set: unknown;
        try {
            set = await options.issuerKeys(iss);
        } catch {
            throw new Unchecked(`the reader's issuer keys for ${JSON.stringify(iss)} could not be read`);
        }
        if (set === undefined) throw new Unchecked(`the reader holds no key for the issuer ${JSON.stringify(iss)}`);
        keys = keysOf(set, `the reader's issuer keys for ${JSON.stringify(iss)}`);
    } else {
        keys = await keysFromIssuerMetadata(iss, input.fetchJson);
    }
    const kid = issued.header.kid;
    const candidates = typeof kid === "string" ? keys.filter((k) => k.kid === kid) : keys;
    if (!candidates.some((k) => jwsVerifies(issued, k, "the issuer JWT"))) {
        throw new Error(typeof kid === "string" && candidates.length === 0
            ? `the issuer ${JSON.stringify(iss)} publishes no key of kid ${JSON.stringify(kid)}`
            : `the issuer JWT's signature does not verify under the keys of the issuer ${JSON.stringify(iss)}`);
    }

    // The payload is trusted from here.
    const sdAlg = issued.payload._sd_alg ?? "sha-256";
    if (typeof sdAlg !== "string") throw new Error("the credential's _sd_alg is not a string");
    if (sdAlg !== "sha-256") throw new Unchecked(`the credential's digests use ${JSON.stringify(sdAlg)}, which this verifier does not compute`);
    const claims = processedSdJwtPayload(issued.payload, disclosures, UNDISCLOSABLE);
    if (typeof claims.vct !== "string") throw new Error("the issuer JWT names no vct");
    checkTimes(claims, input.now, "the credential"); // RFC 9901 § 7.1 step 6

    const cnf = claims.cnf;
    if (!isPlainRecord(cnf)) throw new Error("the credential binds no holder key (cnf)");
    if (!isPlainRecord(cnf.jwk)) throw new Unchecked("the credential binds its holder key by a cnf method other than jwk, which this verifier does not read");
    if (!jwsVerifies(kb, cnf.jwk, "the Key Binding JWT")) throw new Error("the Key Binding JWT's signature does not verify under the holder key the credential binds");
    checkTimes(kb.payload, input.now, "the Key Binding JWT");

    answerQuery(input.request.query, claims);
    return { kind: "shown", issuer: iss, disclosed: claims };
}

/**
 * A verifier for SD-JWT VC presentations, with the issuer keys the builder
 * resolves by its own means, or, when `issuerKeys` is absent, the issuer's
 * JWT VC Issuer Metadata read through the check's `fetchJson` (see the
 * module comment for what it checks and what it does not). The verifier
 * returns what the presentation shows, or unchecked with a reason; it THROWS
 * when the presentation does not verify, so that `checkPresentation`
 * reports it as such.
 */
export function sdJwtVcVerifier(options: SdJwtVcVerifierOptions = {}): PresentationVerifier {
    return async (input) => {
        try {
            return await verify(input, options);
        } catch (err) {
            if (err instanceof Unchecked) return { kind: "unchecked", reason: err.message };
            throw err;
        }
    };
}

/** `sdJwtVcVerifier()`: the issuer's keys from its JWT VC Issuer Metadata,
 *  read through the check's `fetchJson`. */
export const verifySdJwtVcPresentation: PresentationVerifier = sdJwtVcVerifier();
