/**
 * `verifySdJwtVcPresentation` and `sdJwtVcVerifier` over SD-JWT VC
 * presentations this test issues itself: an issuer key (P-256, ES256)
 * published in the issuer's JWT VC Issuer Metadata (SD-JWT VC,
 * draft-ietf-oauth-sd-jwt-vc-28, § 4), which the test's `fetchJson` serves;
 * a holder key (Ed25519, EdDSA) bound in `cnf.jwk`; disclosures built by
 * RFC 9901 § 4.2 (the base64url of the JSON array [salt, name, value],
 * digested with SHA-256 over its ASCII); and a Key Binding JWT whose nonce
 * and aud are an order's challenge and audience. The query is a DCQL
 * credential query of format `dc+sd-jwt` (OpenID for Verifiable
 * Presentations 1.0, § 6). The registry entry is made under a standard name
 * of this test, since the SDK registers none. Each presentation carries, as
 * its `issuerMaterial`, a key of the holder's choosing, which the verifier
 * must not read.
 */
import { describe, expect, it } from "vitest";
import { p256 } from "@noble/curves/p256";
import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha2";
import { hmac } from "@noble/hashes/hmac";
import { utf8ToBytes } from "@noble/hashes/utils";
import type { Hex } from "viem";
import {
    checkPresentation,
    presentationChallenge,
    registerPresentationVerifier,
    sdJwtVcVerifier,
    verifySdJwtVcPresentation,
    SD_JWT_VC_STANDARD,
    type Commitment,
    type PresentationCheckInput,
} from "../src/index.js";
import { b64UrlEncode } from "../src/handoff/ecdh.js";
import type { PresentationRequestV1 } from "../src/clauses/index.js";
import { narrow } from "./narrow.js";

const STANDARD = "test-sd-jwt-vc";
registerPresentationVerifier(STANDARD, verifySdJwtVcPresentation);

const enc = (value: unknown) => b64UrlEncode(utf8ToBytes(JSON.stringify(value)));
const digest = (text: string) => b64UrlEncode(sha256(utf8ToBytes(text)));

const ISS = "https://issuer.example";
const METADATA_URL = "https://issuer.example/.well-known/jwt-vc-issuer";
const VCT = "https://credentials.example/driving-license";

const p256Jwk = (sk: Uint8Array, kid: string) => {
    const pub = p256.getPublicKey(sk, false);
    return { kty: "EC", crv: "P-256", kid, x: b64UrlEncode(pub.slice(1, 33)), y: b64UrlEncode(pub.slice(33)) };
};
const ISSUER_SK = p256.utils.randomPrivateKey();
const ISSUER_JWK = p256Jwk(ISSUER_SK, "k1");
const FORGER_SK = p256.utils.randomPrivateKey();
const FORGER_JWK = p256Jwk(FORGER_SK, "k1");
const HOLDER_SK = ed25519.utils.randomPrivateKey();
const HOLDER_JWK = { kty: "OKP", crv: "Ed25519", x: b64UrlEncode(ed25519.getPublicKey(HOLDER_SK)) };
const OTHER_HOLDER_SK = ed25519.utils.randomPrivateKey();

function jwsEs256(header: object, payload: object, sk = ISSUER_SK): string {
    const input = `${enc(header)}.${enc(payload)}`;
    const sig = p256.sign(utf8ToBytes(input), sk, { prehash: true }).toCompactRawBytes();
    return `${input}.${b64UrlEncode(sig)}`;
}
function jwsEdDsa(header: object, payload: object, sk = HOLDER_SK): string {
    const input = `${enc(header)}.${enc(payload)}`;
    return `${input}.${b64UrlEncode(ed25519.sign(utf8ToBytes(input), sk))}`;
}

const D_CLASS = enc(["salt-1", "license_class", "C"]);
const D_NAME = enc(["salt-2", "family_name", "Doe"]);

interface Opts {
    issuerPayload?: Record<string, unknown>;
    issuerHeader?: Record<string, unknown>;
    issuerSk?: Uint8Array;
    /** Replaces the whole issuer JWT. */
    issued?: string;
    disclosures?: string[];
    kbHeader?: Record<string, unknown>;
    kbPayload?: Record<string, unknown>;
    kbSk?: Uint8Array;
    sdHash?: string;
    noKb?: true;
}
function issuerJwt(opts: Opts = {}): string {
    const payload = {
        iss: ISS, vct: VCT, iat: 1_700_000_000,
        _sd: [digest(D_CLASS), digest(D_NAME)], _sd_alg: "sha-256", cnf: { jwk: HOLDER_JWK }, ...opts.issuerPayload,
    };
    return jwsEs256({ alg: "ES256", typ: "dc+sd-jwt", kid: "k1", ...opts.issuerHeader }, payload, opts.issuerSk);
}
function kbJwt(body: string, challenge: string, audience: string, opts: Opts = {}): string {
    return jwsEdDsa({ alg: "EdDSA", typ: "kb+jwt", ...opts.kbHeader }, {
        iat: 1_700_000_100, nonce: challenge, aud: audience, sd_hash: opts.sdHash ?? digest(body), ...opts.kbPayload,
    }, opts.kbSk);
}
function present(challenge: string, audience: string, opts: Opts = {}): string {
    const body = `${opts.issued ?? issuerJwt(opts)}~${(opts.disclosures ?? [D_CLASS]).map((d) => `${d}~`).join("")}`;
    return opts.noKb ? body : `${body}${kbJwt(body, challenge, audience, opts)}`;
}

const order = (salt: bigint): Commitment => ({
    processId: `0x${"00".repeat(32)}`, buyer: "0x0376AAc07Ad725E01357B1725B5ceC61aE10473c", seller: "0xAd29D7a8aD3639F97798c768202F27C1dE81DC55",
    token: "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f", payment: 100n, runningTotal: 100n,
    checkoutHash: `0x${"4d".repeat(32)}`, salt, commitDeadline: 2000n,
});
const CORE = "0x000000000000000000000000000000000000c0de" as Hex;
const OTHER_CONTRACT = "0x000000000000000000000000000000000000bead" as Hex;
const A = presentationChallenge(order(1n), 31337, CORE);
const B = presentationChallenge(order(2n), 31337, CORE);
const A_ELSEWHERE = presentationChallenge(order(1n), 31337, OTHER_CONTRACT);

const QUERY = { id: "license", format: "dc+sd-jwt", meta: { vct_values: [VCT] }, claims: [{ path: ["license_class"], values: ["C", "CE"] }] };
const REQUEST: PresentationRequestV1 = { holder: "seller", standard: STANDARD, issuers: [ISS], query: QUERY };

const METADATA: Record<string, unknown> = { [METADATA_URL]: { issuer: ISS, jwks: { keys: [ISSUER_JWK] } } };
const serve = (docs: Record<string, unknown>) => async (uri: string) => {
    if (!Object.prototype.hasOwnProperty.call(docs, uri)) throw new Error(`no document at ${uri}`);
    return docs[uri];
};
const input = (text: string, at = A, over: Partial<PresentationCheckInput> = {}): PresentationCheckInput => ({
    request: REQUEST,
    presentation: { standard: STANDARD, presentation: text, issuerMaterial: { keys: [FORGER_JWK] } },
    challenge: at.challenge, audience: at.audience, fetchJson: serve(METADATA), now: 1_700_000_200, ...over,
});
const withQuery = (query: unknown) => ({ request: { ...REQUEST, query } });
const check = (i: PresentationCheckInput) => checkPresentation(i);
const kindOf = async (i: PresentationCheckInput) => (await check(i)).kind;
const refusal = async (i: PresentationCheckInput) => narrow(await check(i), "kind", "does-not-verify").reason;
const uncheckedReason = async (i: PresentationCheckInput) => narrow(await check(i), "kind", "unchecked").reason;

describe("verifySdJwtVcPresentation: the order binding", () => {
    it("a presentation made for order A verifies against the request for order A, and shows only what was disclosed", async () => {
        const outcome = narrow(await check(input(present(A.challenge, A.audience))), "kind", "verifies-against-request");
        expect(outcome.issuer).toBe(ISS);
        expect(outcome.disclosed).toMatchObject({ license_class: "C", vct: VCT });
        expect(outcome.disclosed).not.toHaveProperty("family_name");
        expect(outcome.disclosed).not.toHaveProperty("_sd");
        expect(outcome.disclosed).not.toHaveProperty("_sd_alg");
    });

    it("order B, on the same contract, refuses A's presentation by its nonce alone (the audience is the same)", async () => {
        expect(B.audience).toBe(A.audience);
        expect(await refusal(input(present(A.challenge, A.audience), B))).toMatch(/nonce/);
    });

    it("a presentation whose nonce is right and whose aud names another contract or chain does not verify, by its aud", async () => {
        expect(await refusal(input(present(A.challenge, A_ELSEWHERE.audience)))).toMatch(/aud/);
        expect(await refusal(input(present(A.challenge, `eip155:1:${CORE}`)))).toMatch(/aud/);
        expect(await refusal(input(present(A.challenge, A.audience.replace("c0de", "C0DE"))))).toMatch(/aud/);
    });

    it("the same order under another contract refuses the presentation by its nonce: the orderHash covers the contract", async () => {
        expect(A_ELSEWHERE.challenge).not.toBe(A.challenge);
        expect(await refusal(input(present(A.challenge, A_ELSEWHERE.audience), A_ELSEWHERE))).toMatch(/nonce/);
    });

    it("a nonce or an aud of another JSON type than a string does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { kbPayload: { aud: [A.audience] } })))).toMatch(/aud/);
        expect(await refusal(input(present(A.challenge, A.audience, { kbPayload: { nonce: [A.challenge] } })))).toMatch(/nonce/);
    });

    it("a presentation with no Key Binding JWT does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { noKb: true })))).toMatch(/Key Binding/);
    });

    it("a Key Binding JWT with no iat, or of another typ, does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { kbPayload: { iat: undefined } })))).toMatch(/iat/);
        expect(await refusal(input(present(A.challenge, A.audience, { kbHeader: { typ: "JWT" } })))).toMatch(/kb\+jwt/);
    });
});

describe("verifySdJwtVcPresentation: the issuer's key is the reader's, never the holder's", () => {
    it("a credential the holder signed itself, under the issuer's iss and with its own key as issuerMaterial, does not verify", async () => {
        const text = present(A.challenge, A.audience, { issuerSk: FORGER_SK });
        expect(await refusal(input(text))).toMatch(/does not verify under the keys of the issuer/);
    });

    it("the issuer metadata names another issuer, or cannot be read, or carries no key set: unchecked", async () => {
        const text = present(A.challenge, A.audience);
        expect(await uncheckedReason(input(text, A, { fetchJson: serve({ [METADATA_URL]: { issuer: "https://other.example", jwks: { keys: [ISSUER_JWK] } } }) }))).toMatch(/does not name the issuer/);
        expect(await kindOf(input(text, A, { fetchJson: serve({}) }))).toBe("unchecked");
        expect(await kindOf(input(text, A, { fetchJson: serve({ [METADATA_URL]: { issuer: ISS } }) }))).toBe("unchecked");
        expect(await kindOf(input(text, A, { fetchJson: serve({ [METADATA_URL]: { issuer: ISS, jwks: { keys: [ISSUER_JWK] }, jwks_uri: "https://issuer.example/jwks" } }) }))).toBe("unchecked");
    });

    it("keys by jwks_uri are read through the same fetch", async () => {
        const docs = { [METADATA_URL]: { issuer: ISS, jwks_uri: "https://keys.example/jwks.json" }, "https://keys.example/jwks.json": { keys: [ISSUER_JWK] } };
        expect(await kindOf(input(present(A.challenge, A.audience), A, { fetchJson: serve(docs) }))).toBe("verifies-against-request");
    });

    it("an iss with a path reads the metadata with the well-known segment before the path, its terminating / removed", async () => {
        const iss = "https://issuer.example/tenant/1234/";
        const docs = { "https://issuer.example/.well-known/jwt-vc-issuer/tenant/1234": { issuer: iss, jwks: { keys: [ISSUER_JWK] } } };
        const text = present(A.challenge, A.audience, { issuerPayload: { iss } });
        expect(await kindOf(input(text, A, { fetchJson: serve(docs), request: { ...REQUEST, issuers: [iss] } }))).toBe("verifies-against-request");
    });

    it("an iss that is not an https URL, carries a query or a dot-segment, or is absent: unchecked", async () => {
        for (const iss of ["http://issuer.example", "https://issuer.example?x=1", "https://issuer.example/a/../b", "did:example:123"]) {
            expect(await kindOf(input(present(A.challenge, A.audience, { issuerPayload: { iss } })))).toBe("unchecked");
        }
        expect(await uncheckedReason(input(present(A.challenge, A.audience, { issuerPayload: { iss: undefined } })))).toMatch(/no iss/);
    });

    it("a kid the issuer does not publish does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { issuerHeader: { kid: "k9" } })))).toMatch(/kid/);
    });

    it("a builder's own resolver supplies the keys; one that knows no key leaves it unchecked", async () => {
        const known = sdJwtVcVerifier({ issuerKeys: async (iss) => (iss === ISS ? { keys: [ISSUER_JWK] } : undefined) });
        const text = present(A.challenge, A.audience);
        expect((await known(input(text, A, { fetchJson: serve({}) }))).kind).toBe("shown");
        const none = sdJwtVcVerifier({ issuerKeys: async () => undefined });
        expect((await none(input(text))).kind).toBe("unchecked");
    });
});

describe("verifySdJwtVcPresentation: refused presentations", () => {
    it("a disclosure swapped for one with the same name and another value does not verify", async () => {
        const swapped = enc(["salt-1", "license_class", "CE"]);
        expect(await refusal(input(present(A.challenge, A.audience, { disclosures: [swapped] })))).toMatch(/referenced by no digest/);
    });

    it("an extra disclosure with no digest in the credential does not verify", async () => {
        const stray = enc(["salt-9", "license_class", "CE"]);
        expect(await refusal(input(present(A.challenge, A.audience, { disclosures: [D_CLASS, stray] })))).toMatch(/referenced by no digest/);
    });

    it("a disclosure given twice does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { disclosures: [D_CLASS, D_CLASS] })))).toMatch(/twice/);
    });

    it("a Key Binding JWT signed by another key than cnf's does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { kbSk: OTHER_HOLDER_SK })))).toMatch(/holder key/);
    });

    it("a disclosure dropped or added after the Key Binding JWT was made leaves a stale sd_hash, and does not verify", async () => {
        const both = present(A.challenge, A.audience, { disclosures: [D_CLASS, D_NAME] });
        const dropped = both.replace(`${D_NAME}~`, "");
        expect(await refusal(input(dropped))).toMatch(/sd_hash/);
        const one = present(A.challenge, A.audience);
        const added = one.replace(`${D_CLASS}~`, `${D_CLASS}~${D_NAME}~`);
        expect(await refusal(input(added))).toMatch(/sd_hash/);
    });

    it("an sd_hash that is not the digest of the presentation does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { sdHash: digest("other") })))).toMatch(/sd_hash/);
    });

    it("alg none, on the issuer JWT or on the Key Binding JWT, does not verify", async () => {
        const unsigned = issuerJwt({ issuerHeader: { alg: "none" } });
        expect(await refusal(input(present(A.challenge, A.audience, { issued: unsigned })))).toMatch(/alg none/);
        expect(await refusal(input(present(A.challenge, A.audience, { kbHeader: { alg: "none" } })))).toMatch(/alg none/);
    });

    it("an HS256 token whose secret is the issuer's public key does not verify", async () => {
        const header = enc({ alg: "HS256", typ: "dc+sd-jwt", kid: "k1" });
        const payload = enc({ iss: ISS, vct: VCT, _sd: [digest(D_CLASS)], cnf: { jwk: HOLDER_JWK } });
        const secrets = [utf8ToBytes(JSON.stringify(ISSUER_JWK)), p256.getPublicKey(ISSUER_SK, false), p256.getPublicKey(ISSUER_SK, true)];
        for (const secret of secrets) {
            const mac = b64UrlEncode(hmac(sha256, secret, utf8ToBytes(`${header}.${payload}`)));
            expect(await refusal(input(present(A.challenge, A.audience, { issued: `${header}.${payload}.${mac}` })))).toMatch(/HS256/);
        }
    });

    it("an issuer JWT typed as a plain JWT does not verify; the earlier drafts' vc+sd-jwt is unchecked", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { issuerHeader: { typ: "JWT" } })))).toMatch(/typ/);
        expect(await kindOf(input(present(A.challenge, A.audience, { issuerHeader: { typ: undefined } })))).toBe("does-not-verify");
        expect(await kindOf(input(present(A.challenge, A.audience, { issuerHeader: { typ: "vc+sd-jwt" } })))).toBe("unchecked");
    });

    it("a header naming critical parameters does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { issuerHeader: { crit: ["b64"], b64: false } })))).toMatch(/critical/);
    });

    it("an expired credential does not verify; a credential not yet valid does not verify; an expiry with no time of check is unchecked", async () => {
        const text = present(A.challenge, A.audience, { issuerPayload: { exp: 1_700_000_150 } });
        expect(await refusal(input(text))).toMatch(/exp/);
        expect(await refusal(input(present(A.challenge, A.audience, { issuerPayload: { nbf: 1_700_000_300 } })))).toMatch(/nbf/);
        const { now: _now, ...noTime } = input(text);
        expect(await kindOf(noTime)).toBe("unchecked");
    });

    it("an expired Key Binding JWT does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { kbPayload: { exp: 1_700_000_150 } })))).toMatch(/Key Binding JWT's exp/);
    });

    it("a digest met twice in the credential does not verify, whether it is disclosed or a decoy", async () => {
        const twice = { _sd: [digest(D_CLASS), digest(D_CLASS)] };
        expect(await refusal(input(present(A.challenge, A.audience, { issuerPayload: twice })))).toMatch(/met twice/);
        const decoy = digest("decoy");
        expect(await refusal(input(present(A.challenge, A.audience, { issuerPayload: { _sd: [digest(D_CLASS), decoy], extra: [{ "...": decoy }] } })))).toMatch(/met twice/);
    });

    it("a disclosure of a claim SD-JWT VC keeps out of disclosures does not verify", async () => {
        const exp = enc(["salt-3", "exp", 9_999_999_999]);
        expect(await refusal(input(present(A.challenge, A.audience, { issuerPayload: { _sd: [digest(D_CLASS), digest(exp)] }, disclosures: [D_CLASS, exp] })))).toMatch(/keeps out of disclosures/);
        const kid = enc(["salt-4", "kid", "x"]);
        const cnf = { jwk: HOLDER_JWK, _sd: [digest(kid)] };
        expect(await refusal(input(present(A.challenge, A.audience, { issuerPayload: { cnf }, disclosures: [D_CLASS, kid] })))).toMatch(/keeps out of disclosures/);
    });

    it("a disclosure naming _sd, ..., or a claim already present does not verify", async () => {
        for (const name of ["_sd", "...", "vct_other"]) {
            const d = enc(["salt-5", name, "x"]);
            const extra = name === "vct_other" ? { vct_other: "y" } : {};
            expect(await kindOf(input(present(A.challenge, A.audience, { issuerPayload: { _sd: [digest(D_CLASS), digest(d)], ...extra }, disclosures: [D_CLASS, d] })))).toBe("does-not-verify");
        }
    });

    it("a digest object with another key beside ..., or ... outside an array, does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { issuerPayload: { list: [{ "...": digest("d"), x: 1 }] } })))).toMatch(/another key/);
        expect(await refusal(input(present(A.challenge, A.audience, { issuerPayload: { obj: { "...": digest("d") } } })))).toMatch(/outside an array/);
    });

    it("a credential with no cnf does not verify; a cnf with no jwk is unchecked", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { issuerPayload: { cnf: undefined } })))).toMatch(/cnf/);
        expect(await kindOf(input(present(A.challenge, A.audience, { issuerPayload: { cnf: { kid: "holder-1" } } })))).toBe("unchecked");
    });

    it("a JWT with extra .-separated parts or trailing garbage does not verify", async () => {
        const issued = issuerJwt();
        for (const bad of [`${issued}.xyz`, `${issued}!`, `${issued} `]) {
            expect(await kindOf(input(present(A.challenge, A.audience, { issued: bad })))).toBe("does-not-verify");
        }
        const good = present(A.challenge, A.audience);
        expect(await kindOf(input(`${good}.extra`))).toBe("does-not-verify");
        expect(await kindOf(input(`${good}~`))).toBe("does-not-verify");
    });

    it("non-canonical base64url (padding, + or /, spare bits set) does not verify, even with an sd_hash over the altered text", async () => {
        const padded = `${D_CLASS}${"=".repeat((4 - (D_CLASS.length % 4)) % 4 || 1)}`;
        expect(await kindOf(input(present(A.challenge, A.audience, { disclosures: [padded] })))).toBe("does-not-verify");
        const issued = issuerJwt();
        const cut = issued.lastIndexOf(".") + 1;
        for (const ch of ["+", "/"]) {
            const alien = `${issued.slice(0, cut)}${ch}${issued.slice(cut + 1)}`;
            expect(await refusal(input(present(A.challenge, A.audience, { issued: alien })))).toMatch(/base64url/);
        }
        // 64 signature bytes are 86 characters whose last carries 4 spare bits:
        // setting one leaves the bytes unchanged and the text non-canonical.
        const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        const last = alphabet.indexOf(issued[issued.length - 1]!);
        const alias = `${issued.slice(0, -1)}${alphabet[last | 1]}`;
        expect(alias).not.toBe(issued);
        expect(await refusal(input(present(A.challenge, A.audience, { issued: alias })))).toMatch(/canonical/);
    });
});

describe("verifySdJwtVcPresentation: the DCQL credential query", () => {
    const text = () => present(A.challenge, A.audience);

    it("a query claim the presentation does not disclose, or a value the query does not accept, does not verify", async () => {
        expect(await kindOf(input(present(A.challenge, A.audience, { disclosures: [D_NAME] })))).toBe("does-not-verify");
        expect(await kindOf(input(text(), A, withQuery({ ...QUERY, claims: [{ path: ["license_class"], values: ["A"] }] })))).toBe("does-not-verify");
    });

    it("values match by type and value: the string \"1\" does not answer the integer 1", async () => {
        const d = enc(["salt-6", "points", "1"]);
        const t = present(A.challenge, A.audience, { issuerPayload: { _sd: [digest(D_CLASS), digest(d)] }, disclosures: [D_CLASS, d] });
        expect(await kindOf(input(t, A, withQuery({ ...QUERY, claims: [{ path: ["points"], values: [1] }] })))).toBe("does-not-verify");
        expect(await kindOf(input(t, A, withQuery({ ...QUERY, claims: [{ path: ["points"], values: ["1"] }] })))).toBe("verifies-against-request");
    });

    it("a vct the query does not name does not verify; one of the credential's aka_vcts answers it", async () => {
        expect(await kindOf(input(text(), A, withQuery({ ...QUERY, meta: { vct_values: ["urn:other"] } })))).toBe("does-not-verify");
        const aka = present(A.challenge, A.audience, { issuerPayload: { aka_vcts: ["urn:general"] } });
        expect(await kindOf(input(aka, A, withQuery({ ...QUERY, meta: { vct_values: ["urn:general"] } })))).toBe("verifies-against-request");
    });

    it("claim_sets: one answered set verifies, none answered does not", async () => {
        const claims = [{ id: "a", path: ["license_class"] }, { id: "b", path: ["family_name"] }];
        expect(await kindOf(input(text(), A, withQuery({ ...QUERY, claims, claim_sets: [["b"], ["a"]] })))).toBe("verifies-against-request");
        expect(await kindOf(input(text(), A, withQuery({ ...QUERY, claims, claim_sets: [["a", "b"]] })))).toBe("does-not-verify");
    });

    it("a null step selects every element of an array; a step into a value of the wrong kind answers nothing", async () => {
        const t = present(A.challenge, A.audience, { issuerPayload: { categories: ["B", "C"] } });
        expect(await kindOf(input(t, A, withQuery({ ...QUERY, claims: [{ path: ["categories", null], values: ["C"] }] })))).toBe("verifies-against-request");
        expect(await kindOf(input(t, A, withQuery({ ...QUERY, claims: [{ path: ["categories", "x"] }] })))).toBe("does-not-verify");
        expect(await kindOf(input(t, A, withQuery({ ...QUERY, claims: [{ path: ["categories", 5] }] })))).toBe("does-not-verify");
    });

    it("a whole DCQL query of one credential is read; one of two credentials is unchecked", async () => {
        expect(await kindOf(input(text(), A, withQuery({ credentials: [QUERY] })))).toBe("verifies-against-request");
        expect(await kindOf(input(text(), A, withQuery({ credentials: [QUERY, { ...QUERY, id: "x" }] })))).toBe("unchecked");
    });

    it("a query it does not read is unchecked: another format, no vct_values, trusted_authorities, a malformed path or values, not an object", async () => {
        const cases: unknown[] = [
            "license",
            { ...QUERY, format: "mso_mdoc" },
            { ...QUERY, format: undefined },
            { ...QUERY, meta: {} },
            { ...QUERY, trusted_authorities: [{ type: "aki", values: ["x"] }] },
            { ...QUERY, claims: [{ path: ["license_class", -1] }] },
            { ...QUERY, claims: [{ path: ["license_class", true] }] },
            { ...QUERY, claims: [{ path: ["license_class"], values: [{ a: 1 }] }] },
            { ...QUERY, claims: [] },
            { ...QUERY, claims: undefined, claim_sets: [["a"]] },
            { ...QUERY, claims: [{ id: "a", path: ["license_class"] }], claim_sets: [["zz"]] },
        ];
        for (const q of cases) expect(await kindOf(input(text(), A, withQuery(q)))).toBe("unchecked");
    });

    it("a query that names no claims asks for none, and the credential's type alone answers it", async () => {
        expect(await kindOf(input(text(), A, withQuery({ ...QUERY, claims: undefined })))).toBe("verifies-against-request");
    });
});

describe("verifySdJwtVcPresentation: what it leaves unchecked", () => {
    it("an algorithm it does not check, or an _sd_alg it does not compute, is unchecked", async () => {
        expect(await kindOf(input(present(A.challenge, A.audience, { issuerHeader: { alg: "ES384" } })))).toBe("unchecked");
        expect(await kindOf(input(present(A.challenge, A.audience, { issuerPayload: { _sd_alg: "sha-512" } })))).toBe("unchecked");
    });

    it("a request asking for a fresh status is unchecked, since this verifier reads no status list", async () => {
        expect(await kindOf(input(present(A.challenge, A.audience), A, { request: { ...REQUEST, maxStatusAge: 3600 } }))).toBe("unchecked");
    });

    it("the SDK registers no verifier: its suggested standard name is unchecked until a builder registers it", async () => {
        const i = input(present(A.challenge, A.audience));
        expect(await kindOf({ ...i, request: { ...REQUEST, standard: SD_JWT_VC_STANDARD }, presentation: { ...i.presentation, standard: SD_JWT_VC_STANDARD } })).toBe("unchecked");
    });
});
