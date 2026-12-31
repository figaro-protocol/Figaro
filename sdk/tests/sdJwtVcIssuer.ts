/**
 * What a test that issues its own SD-JWT VC presentations starts from: the
 * encodings of RFC 9901 § 4.2 (the base64url of a JSON value, and its SHA-256
 * digest), the two JWS signers, the issuer and the credential type, the
 * holder's key, one disclosure, the order a presentation is bound to, and a
 * `fetchJson` over fixed documents.
 */
import { p256 } from "@noble/curves/p256";
import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha2";
import { utf8ToBytes } from "@noble/hashes/utils";
import type { Hex } from "viem";
import { checkPresentation, type Commitment, type PresentationCheckInput } from "../src/index.js";
import { b64UrlEncode } from "../src/handoff/ecdh.js";
import { narrow } from "../../test/fixtures/narrow.js";
import { VECTOR_BUYER, VECTOR_SELLER } from "./parties.js";
import { word } from "./hex.js";

/** A value written as this string is encoded as the number 1e999, which no
 *  JavaScript number stringifies to and `JSON.parse` reads as Infinity. */
export const OVERFLOW = "<1e999>";
export const enc = (value: unknown) => b64UrlEncode(utf8ToBytes(JSON.stringify(value).replaceAll(`"${OVERFLOW}"`, "1e999")));
export const digest = (text: string) => b64UrlEncode(sha256(utf8ToBytes(text)));

export const ISS = "https://issuer.example";
export const METADATA_URL = "https://issuer.example/.well-known/jwt-vc-issuer";
export const VCT = "https://credentials.example/driving-license";

/** The public JWK of the P-256 key `sk`, under `kid`. */
export const p256Jwk = (sk: Uint8Array, kid: string) => {
    const pub = p256.getPublicKey(sk, false);
    return { kty: "EC", crv: "P-256", kid, x: b64UrlEncode(pub.slice(1, 33)), y: b64UrlEncode(pub.slice(33)) };
};

/** The holder's key, bound in the credential's `cnf.jwk`. */
export const HOLDER_SK = ed25519.utils.randomPrivateKey();
export const HOLDER_JWK = { kty: "OKP", crv: "Ed25519", x: b64UrlEncode(ed25519.getPublicKey(HOLDER_SK)) };

/** A compact JWS signed with ES256 by the P-256 key `sk`. */
export function jwsEs256(header: object, payload: object, sk: Uint8Array): string {
    const input = `${enc(header)}.${enc(payload)}`;
    const sig = p256.sign(utf8ToBytes(input), sk, { prehash: true }).toCompactRawBytes();
    return `${input}.${b64UrlEncode(sig)}`;
}

/** A compact JWS signed with EdDSA by the Ed25519 key `sk`. */
export function jwsEdDsa(header: object, payload: object, sk: Uint8Array): string {
    const input = `${enc(header)}.${enc(payload)}`;
    return `${input}.${b64UrlEncode(ed25519.sign(utf8ToBytes(input), sk))}`;
}

/** The disclosure of the license class. */
export const D_CLASS = enc(["salt-1", "license_class", "C"]);

/** The times the presentations carry: the credential's issue, the holder's
 *  Key Binding JWT, a moment between it and the check, and the check. */
export const ISSUED_AT = 1_700_000_000;
export const BOUND_AT = ISSUED_AT + 100;
export const BEFORE_CHECK = ISSUED_AT + 150;
export const CHECKED_AT = ISSUED_AT + 200;

/** The payload of a credential that discloses the license class, `over` naming what a test adds or changes. */
export const credential = (over: Record<string, unknown> = {}) => ({
    iss: ISS, vct: VCT, iat: ISSUED_AT, _sd: [digest(D_CLASS)], _sd_alg: "sha-256", cnf: { jwk: HOLDER_JWK }, ...over,
});

/** `body`, an issued credential and its disclosures, with the holder's Key
 *  Binding JWT for the order `at`; `kb` names what a test changes in it. */
export function keyBound(
    body: string, at: { challenge: string; audience: string },
    kb: { header?: Record<string, unknown>; payload?: Record<string, unknown>; sk?: Uint8Array } = {},
): string {
    const payload = { iat: BOUND_AT, nonce: at.challenge, aud: at.audience, sd_hash: digest(body), ...kb.payload };
    return `${body}${jwsEdDsa({ alg: "EdDSA", typ: "kb+jwt", ...kb.header }, payload, kb.sk ?? HOLDER_SK)}`;
}

/** The credential query for a license whose class is one of `values`. */
export const licenseQuery = (values: string[]) =>
    ({ id: "license", format: "dc+sd-jwt", meta: { vct_values: [VCT] }, claims: [{ path: ["license_class"], values }] });

/** The issuer's metadata document, publishing `keys`. */
export const issuerMetadata = (keys: unknown[]): Record<string, unknown> => ({ [METADATA_URL]: { issuer: ISS, jwks: { keys } } });

/** The order a presentation is made for; `salt` tells two orders apart, and
 *  `checkoutHash` is the agreement's when the test reads one. */
export const order = (salt: bigint, checkoutHash: Hex = `0x${"4d".repeat(32)}`): Commitment => ({
    processId: word(0), buyer: VECTOR_BUYER, seller: VECTOR_SELLER,
    token: "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f", payment: 100n, runningTotal: 100n,
    checkoutHash, salt, commitDeadline: 2000n,
});

/** The contract the presentations are bound to. Its lowercase letters let a
 *  test write the audience in another letter case. */
export const CONTRACT = "0x000000000000000000000000000000000000c0de" as Hex;

/** A `fetchJson` that serves `docs` by URI and fails for any other. */
export const serve = <T>(docs: Record<string, T>) => async (uri: string) => {
    if (!Object.prototype.hasOwnProperty.call(docs, uri)) throw new Error(`no document at ${uri}`);
    return docs[uri] as T;
};

/** The reason `input` does not verify, and the reason it goes unchecked. */
export const refusal = async (input: PresentationCheckInput) => narrow(await checkPresentation(input), "kind", "does-not-verify").reason;
export const uncheckedReason = async (input: PresentationCheckInput) => narrow(await checkPresentation(input), "kind", "unchecked").reason;
