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
    type PresentationCheckInput,
} from "../src/index.js";
import { b64UrlEncode } from "../src/handoff/ecdh.js";
import { jwsVerifies, processedSdJwtPayload, readCompactJws, sdJwtDigest } from "../src/sdJwtVc.js";
import type { PresentationRequestV1 } from "../src/clauses/index.js";
import { narrow } from "../../test/fixtures/narrow.js";
import {
    CONTRACT, D_CLASS, digest, enc, HOLDER_JWK, HOLDER_SK, ISS, jwsEdDsa, jwsEs256, METADATA_URL, order, OVERFLOW, p256Jwk, refusal, serve, uncheckedReason, VCT,
} from "./sdJwtVcIssuer.js";
import { CHAIN_ID } from "./parties.js";

const STANDARD = "test-sd-jwt-vc";
registerPresentationVerifier(STANDARD, verifySdJwtVcPresentation);

const ISSUER_SK = p256.utils.randomPrivateKey();
const ISSUER_JWK = p256Jwk(ISSUER_SK, "k1");
const FORGER_SK = p256.utils.randomPrivateKey();
const FORGER_JWK = p256Jwk(FORGER_SK, "k1");
const OTHER_HOLDER_SK = ed25519.utils.randomPrivateKey();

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
    return jwsEs256({ alg: "ES256", typ: "dc+sd-jwt", kid: "k1", ...opts.issuerHeader }, payload, opts.issuerSk ?? ISSUER_SK);
}
function kbJwt(body: string, challenge: string, audience: string, opts: Opts = {}): string {
    return jwsEdDsa({ alg: "EdDSA", typ: "kb+jwt", ...opts.kbHeader }, {
        iat: 1_700_000_100, nonce: challenge, aud: audience, sd_hash: opts.sdHash ?? digest(body), ...opts.kbPayload,
    }, opts.kbSk ?? HOLDER_SK);
}
function present(challenge: string, audience: string, opts: Opts = {}): string {
    const body = `${opts.issued ?? issuerJwt(opts)}~${(opts.disclosures ?? [D_CLASS]).map((d) => `${d}~`).join("")}`;
    return opts.noKb ? body : `${body}${kbJwt(body, challenge, audience, opts)}`;
}

const CORE = CONTRACT;
const OTHER_CONTRACT = "0x000000000000000000000000000000000000bead" as Hex;
const A = presentationChallenge(order(1n), CHAIN_ID, CORE);
const B = presentationChallenge(order(2n), CHAIN_ID, CORE);
const A_ELSEWHERE = presentationChallenge(order(1n), CHAIN_ID, OTHER_CONTRACT);

const QUERY = { id: "license", format: "dc+sd-jwt", meta: { vct_values: [VCT] }, claims: [{ path: ["license_class"], values: ["C", "CE"] }] };
const REQUEST: PresentationRequestV1 = { holder: "seller", standard: STANDARD, issuers: [ISS], query: QUERY };

const METADATA: Record<string, unknown> = { [METADATA_URL]: { issuer: ISS, jwks: { keys: [ISSUER_JWK] } } };
const input = (text: string, at = A, over: Partial<PresentationCheckInput> = {}): PresentationCheckInput => ({
    request: REQUEST,
    presentation: { standard: STANDARD, presentation: text, issuerMaterial: { keys: [FORGER_JWK] } },
    challenge: at.challenge, audience: at.audience, fetchJson: serve(METADATA), now: 1_700_000_200, ...over,
});
const withQuery = (query: unknown) => ({ request: { ...REQUEST, query } });
const check = (i: PresentationCheckInput) => checkPresentation(i);
const kindOf = async (i: PresentationCheckInput) => (await check(i)).kind;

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

    it("a request asking for a fresh status of a credential that carries no status is unchecked", async () => {
        expect(await kindOf(input(present(A.challenge, A.audience), A, { request: { ...REQUEST, maxStatusAge: 3600 } }))).toBe("unchecked");
    });

    it("the SDK registers no verifier: its suggested standard name is unchecked until a builder registers it", async () => {
        const i = input(present(A.challenge, A.audience));
        expect(await kindOf({ ...i, request: { ...REQUEST, standard: SD_JWT_VC_STANDARD }, presentation: { ...i.presentation, standard: SD_JWT_VC_STANDARD } })).toBe("unchecked");
    });
});

// The text with the signature of its last JWT replaced by `octets` octets of 07.
const reSigned = (text: string, octets: number) => `${text.slice(0, text.lastIndexOf(".") + 1)}${b64UrlEncode(new Uint8Array(octets).fill(7))}`;
// A disclosure of `rest`, under a salt made from it.
const disclosure = (...rest: unknown[]) => enc([digest(JSON.stringify(rest)), ...rest]);
const read = (jwt: string) => readCompactJws(jwt, "the token");
const es256Token = () => read(jwsEs256({ alg: "ES256" }, {}, ISSUER_SK));
const edDsaToken = () => read(jwsEdDsa({ alg: "EdDSA" }, {}, HOLDER_SK));
/** A check whose issuer metadata is `ISS`'s, with `over` in place of its members. */
const metadata = (over: Record<string, unknown>, docs: Record<string, unknown> = {}) => ({
    fetchJson: serve({ [METADATA_URL]: { issuer: ISS, jwks: { keys: [ISSUER_JWK] }, ...over }, ...docs }),
});
/** A presentation for order A whose issuer JWT holds `issuerPayload`. */
const holding = (issuerPayload: Record<string, unknown>, disclosures: string[] = [D_CLASS], query: unknown = QUERY) =>
    input(present(A.challenge, A.audience, { issuerPayload, disclosures }), A, withQuery(query));
const TYPE_ONLY = { ...QUERY, claims: undefined };

describe("jwsVerifies: a signature or a key of another form than the alg's", () => {
    it.each([1, 63, 65])("an ES256 signature of %i octets does not verify", (octets) => {
        const jws = read(reSigned(jwsEs256({ alg: "ES256" }, {}, ISSUER_SK), octets));
        expect(jwsVerifies(jws, ISSUER_JWK, "the token")).toBe(false);
    });

    it.each(["kty", "crv"].flatMap((member) => {
        const [before, after] = member === "kty" ? ["AKP", "RSA"] : ["P-1", "P-384"];
        const own = member === "kty" ? "EC" : "P-256";
        return [before, after, undefined, [own]].map((value) => ({ member, value }));
    }))("a good ES256 signature and the P-256 point under $member $value does not verify", ({ member, value }) => {
        expect(jwsVerifies(es256Token(), ISSUER_JWK, "the token")).toBe(true);
        expect(jwsVerifies(es256Token(), { ...ISSUER_JWK, [member]: value }, "the token")).toBe(false);
    });

    it.each([
        { member: "kty", value: "AKP" }, { member: "kty", value: "RSA" }, { member: "kty", value: undefined }, { member: "kty", value: ["OKP"] },
        { member: "crv", value: "BLS12381G1" }, { member: "crv", value: "X25519" }, { member: "crv", value: undefined }, { member: "crv", value: ["Ed25519"] },
    ])("a good Ed25519 signature and the key under $member $value does not verify", ({ member, value }) => {
        expect(jwsVerifies(edDsaToken(), HOLDER_JWK, "the token")).toBe(true);
        expect(jwsVerifies(edDsaToken(), { ...HOLDER_JWK, [member]: value }, "the token")).toBe(false);
    });

    it("a P-256 point cut into 31 and 33 octets does not verify", () => {
        const point = p256.getPublicKey(ISSUER_SK, false);
        const cut = { ...ISSUER_JWK, x: b64UrlEncode(point.slice(1, 32)), y: b64UrlEncode(point.slice(32)) };
        expect(jwsVerifies(es256Token(), cut, "the token")).toBe(false);
    });

    it.each([
        { alg: "ES256", key: { ...ISSUER_JWK, x: "!!" } },
        { alg: "ES256", key: { ...ISSUER_JWK, y: "!!" } },
        { alg: "ES256", key: { ...ISSUER_JWK, y: undefined } },
        { alg: "EdDSA", key: { ...HOLDER_JWK, x: "!!" } },
    ])("an $alg signature under a key whose x is $key.x and y is $key.y does not verify", ({ alg, key }) => {
        expect(jwsVerifies(alg === "ES256" ? es256Token() : edDsaToken(), key, "the token")).toBe(false);
    });
});

describe("verifySdJwtVcPresentation: an alg that is not the key's", () => {
    it("an issuer JWT of alg EdDSA under the issuer's P-256 key, with 64 octets of 07, does not verify", async () => {
        const issued = reSigned(issuerJwt({ issuerHeader: { alg: "EdDSA" } }), 64);
        expect(await refusal(input(present(A.challenge, A.audience, { issued })))).toMatch(/does not verify under the keys/);
    });

    it("a Key Binding JWT of alg ES256 over an Ed25519 holder key, with 64 octets of 07, does not verify", async () => {
        const text = reSigned(present(A.challenge, A.audience, { kbHeader: { alg: "ES256" } }), 64);
        expect(await refusal(input(text))).toMatch(/holder key/);
    });

    it("an issuer that publishes an X25519 key: an EdDSA issuer JWT with 64 octets of 07 does not verify", async () => {
        const issued = reSigned(issuerJwt({ issuerHeader: { alg: "EdDSA", kid: undefined } }), 64);
        const keys = [ISSUER_JWK, { ...HOLDER_JWK, crv: "X25519" }];
        expect(await refusal(input(present(A.challenge, A.audience, { issued }), A, metadata({ jwks: { keys } })))).toMatch(/does not verify under the keys/);
    });

    it.each(["ES2", "RS256"])("alg %s over a good Ed25519 signature is unchecked", async (alg) => {
        expect(await uncheckedReason(input(present(A.challenge, A.audience, { kbHeader: { alg } })))).toMatch(/does not check/);
    });
});

describe("verifySdJwtVcPresentation: the use the issuer states for a key", () => {
    const published = (use: unknown) => input(present(A.challenge, A.audience), A, metadata({ jwks: { keys: [{ ...ISSUER_JWK, use }] } }));

    it("a key of use sig verifies", async () => {
        expect(await kindOf(published("sig"))).toBe("verifies-against-request");
    });

    it.each(["enc", "wrap", ["sig"], null])("a key of use %j does not verify", async (use) => {
        expect(await kindOf(published(use))).toBe("does-not-verify");
    });

    it("a key whose x is not base64url, published before the good one under the same kid, does not stop the check", async () => {
        const keys = [{ ...ISSUER_JWK, x: "!!" }, ISSUER_JWK];
        expect(await kindOf(input(present(A.challenge, A.audience), A, metadata({ jwks: { keys } })))).toBe("verifies-against-request");
    });
});

describe("verifySdJwtVcPresentation: a claim the query's values or path do not reach", () => {
    const asks = (claim: Record<string, unknown>) => holding({ word: "C", number: 0, categories: ["B", "C"] }, [D_CLASS], { ...QUERY, claims: [claim] });

    it.each([
        { path: ["word"], values: ["D"] },
        { path: ["number"], values: [1] },
        { path: ["categories", 0], values: ["C"] },
        { path: ["categories", 2] },
        { path: ["word", "0"] },
        { path: ["word", "length"] },
        { path: ["word", 0] },
        { path: ["word", null] },
    ])("$path with values $values does not verify", async (claim) => {
        expect(await kindOf(asks(claim))).toBe("does-not-verify");
    });

    it.each([
        { path: ["categories", 0], values: ["B"] },
        { path: ["categories", 1] },
    ])("$path with values $values verifies", async (claim) => {
        expect(await kindOf(asks(claim))).toBe("verifies-against-request");
    });

    it("an empty path, or an empty claim set, is unchecked", async () => {
        expect(await kindOf(asks({ path: [] }))).toBe("unchecked");
        expect(await kindOf(holding({}, [D_CLASS], { ...QUERY, claim_sets: [[]] }))).toBe("unchecked");
    });
});

describe("verifySdJwtVcPresentation: an exp or a nbf that is no finite number", () => {
    it.each(["exp", "nbf"].flatMap((claim) => [null, "abc", "1800000000", OVERFLOW].map((at) => ({ claim, at }))))(
        "$claim written $at does not verify", async ({ claim, at }) => {
            expect(await refusal(holding({ [claim]: at }))).toMatch(/is not a number/);
        });
});

describe("verifySdJwtVcPresentation: the issuer's documents, each of them served", () => {
    const text = () => present(A.challenge, A.audience);

    it.each(["https://a.example", undefined, [ISS]])("metadata whose issuer is %j is unchecked", async (issuer) => {
        expect(await uncheckedReason(input(text(), A, metadata({ issuer })))).toMatch(/does not name the issuer/);
    });

    it.each(["/a/../b", "/a/./b", "/a/%2E%2E/b"])("an iss with the path %s is unchecked", async (path) => {
        const iss = `${ISS}${path}`;
        const docs = { [`${METADATA_URL}${path}`]: { issuer: iss, jwks: { keys: [ISSUER_JWK] } } };
        const made = present(A.challenge, A.audience, { issuerPayload: { iss } });
        expect(await uncheckedReason(input(made, A, { fetchJson: serve(docs) }))).toMatch(/dot-segment/);
    });

    const keySet = "https://keys.example/jwks.json";
    it("a jwks_uri over http is unchecked", async () => {
        const uri = keySet.replace("https", "http");
        const served = metadata({ jwks: undefined, jwks_uri: uri }, { [uri]: { keys: [ISSUER_JWK] } });
        expect(await uncheckedReason(input(text(), A, served))).toMatch(/not an https URL/);
    });

    it.each([{ jwks: null, jwks_uri: keySet }, { jwks_uri: null }])("metadata with jwks and jwks_uri, one of them null (%o), is unchecked", async (over) => {
        expect(await uncheckedReason(input(text(), A, metadata(over, { [keySet]: { keys: [ISSUER_JWK] } })))).toMatch(/neither or both/);
    });

    it("an empty iss that the reader's own resolver answers is unchecked", async () => {
        const verifier = sdJwtVcVerifier({ issuerKeys: async () => ({ keys: [ISSUER_JWK] }) });
        const made = present(A.challenge, A.audience, { issuerPayload: { iss: "" } });
        expect((await verifier(input(made))).kind).toBe("unchecked");
    });
});

describe("verifySdJwtVcPresentation: a Key Binding JWT's typ, iat and sd_hash", () => {
    it.each([undefined, "zz", ["kb+jwt"]])("typ %j does not verify", async (typ) => {
        expect(await refusal(input(present(A.challenge, A.audience, { kbHeader: { typ } })))).toMatch(/kb\+jwt/);
    });

    it("an iat of 1e999 does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { kbPayload: { iat: OVERFLOW } })))).toMatch(/iat/);
    });

    it("the right sd_hash inside a list does not verify", async () => {
        const issued = issuerJwt();
        const sdHash = [digest(`${issued}~${D_CLASS}~`)];
        expect(await refusal(input(present(A.challenge, A.audience, { issued, kbPayload: { sd_hash: sdHash } })))).toMatch(/sd_hash/);
    });
});

describe("processedSdJwtPayload: disclosures and digests it refuses", () => {
    const process = (payload: Record<string, unknown>, ...disclosures: string[]) => () => processedSdJwtPayload(payload, disclosures, new Set(["kept"]));
    const property = (d: string) => process({ _sd: [sdJwtDigest(d)] }, d);
    const element = (d: string) => process({ list: [{ "...": sdJwtDigest(d) }] }, d);

    it("an element of a claim named as undisclosable, or a property inside a list under it", () => {
        const item = disclosure("x");
        expect(process({ kept: [{ "...": sdJwtDigest(item) }] }, item)).toThrow(/keeps out of disclosures/);
        const prop = disclosure("n", "x");
        expect(process({ kept: { list: [{ _sd: [sdJwtDigest(prop)] }] } }, prop)).toThrow(/keeps out of disclosures/);
    });

    const deep = { _sd_alg: "sha-256" };
    it.each([
        { where: "in an object", run: process({ nest: deep }) },
        { where: "in an element of a list", run: process({ list: [deep] }) },
        { where: "in a disclosed element", run: element(disclosure(deep)) },
        { where: "in a disclosed property", run: property(disclosure("nest", deep)) },
    ])("_sd_alg $where", ({ run }) => {
        expect(run).toThrow(/_sd_alg stands below/);
    });

    it.each([
        { what: "a salt that is a number", d: enc([5, "n", "v"]) },
        { what: "an object with a length of 3", d: enc({ 0: digest("salt"), 1: "n", 2: "v", length: 3 }) },
    ])("$what", ({ d }) => {
        expect(property(d)).toThrow(/a disclosure is an array/);
    });

    it("a digest that is a number", () => {
        expect(process({ _sd: [5] })).toThrow(/a digest is a string/);
    });

    it("an _sd that is a text", () => {
        expect(process({ _sd: "abc" })).toThrow(/not an array of digests/);
    });

    it("a disclosure of a name and a value for a list element", () => {
        expect(element(disclosure("n", "v"))).toThrow(/not a salt and a value/);
    });

    it("a disclosure of a value alone for a property", () => {
        expect(property(disclosure("v"))).toThrow(/not a salt, a name and a value/);
    });

    it("a name that is a number", () => {
        expect(property(disclosure(5, "v"))).toThrow(/which it may not/);
    });
});

describe("processedSdJwtPayload: what it keeps", () => {
    it("claims whose names sort before _sd, at the top and below it", () => {
        const claims = { License: "x", "12": 1, nest: { License: "y" } };
        expect(processedSdJwtPayload({ ...claims, _sd_alg: "sha-256" }, [])).toEqual(claims);
    });

    it.each(["", "$id"])("a disclosed claim named %j", (name) => {
        const d = disclosure(name, "v");
        expect(processedSdJwtPayload({ _sd: [sdJwtDigest(d)] }, [d])).toEqual({ [name]: "v" });
    });

    it("a disclosed nested exp, inside a list and inside a disclosure too, though exp is named as undisclosable", () => {
        const [inList, inProperty, exp] = [disclosure("exp", 1), disclosure("exp", 2), disclosure("exp", 3)];
        const outer = disclosure("outer", { _sd: [sdJwtDigest(inProperty)] });
        const payload = { list: [{ _sd: [sdJwtDigest(inList)] }], _sd: [sdJwtDigest(outer)], nest: { _sd: [sdJwtDigest(exp)] } };
        expect(processedSdJwtPayload(payload, [inList, inProperty, exp, outer], new Set(["exp"]))).toEqual({ list: [{ exp: 1 }], outer: { exp: 2 }, nest: { exp: 3 } });
    });
});

describe("verifySdJwtVcPresentation: the issuer JWT's claims and typ", () => {
    it.each([null, "abc", [], [5]])("aka_vcts %j does not verify, though the vct answers the query", async (aka) => {
        expect(await refusal(holding({ aka_vcts: aka }))).toMatch(/aka_vcts is not/);
    });

    it("no vct does not verify, though aka_vcts answers the query", async () => {
        expect(await refusal(holding({ vct: undefined, aka_vcts: [VCT] }))).toMatch(/no vct/);
    });

    it("an _sd_alg of the empty text is unchecked; 0 and false do not verify", async () => {
        expect(await kindOf(holding({ _sd_alg: "" }))).toBe("unchecked");
        expect(await kindOf(holding({ _sd_alg: 0 }))).toBe("does-not-verify");
        expect(await kindOf(holding({ _sd_alg: false }))).toBe("does-not-verify");
    });

    it("the typ dc+sd-jwt inside a list does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { issuerHeader: { typ: ["dc+sd-jwt"] } })))).toMatch(/typ/);
    });
});

describe("verifySdJwtVcPresentation: more queries it does not read", () => {
    const twice = [{ id: "a", path: ["license_class"] }, { id: "a", path: ["license_class"] }];
    it.each([
        { what: "credential_sets", q: { credentials: [QUERY], credential_sets: [{ options: [["license"]] }] } },
        { what: "credential_sets null", q: { credentials: [QUERY], credential_sets: null } },
        { what: "credentials null beside one query's members", q: { ...QUERY, credentials: null } },
        { what: "a number in vct_values", q: { ...QUERY, meta: { vct_values: [VCT, 5] } } },
        { what: "a value of 1.5", q: { ...QUERY, claims: [{ path: ["license_class"], values: ["C", 1.5] }] } },
        { what: "a claim id of 5", q: { ...QUERY, claims: [{ id: 5, path: ["license_class"] }] } },
        { what: "a claim id of null", q: { ...QUERY, claims: [{ id: null, path: ["license_class"] }] } },
        { what: "two claims of one id", q: { ...QUERY, claims: twice } },
        { what: "the format in a list", q: { ...QUERY, format: ["dc+sd-jwt"] } },
        { what: "trusted_authorities null", q: { ...QUERY, trusted_authorities: null } },
        { what: "claims null", q: { ...QUERY, claims: null } },
        { what: "claim_sets null with no claims", q: { ...QUERY, claims: undefined, claim_sets: null } },
        { what: "claim_sets null with claims", q: { ...QUERY, claim_sets: null } },
    ])("$what: unchecked", async ({ q }) => {
        expect(await kindOf(holding({}, [D_CLASS], q))).toBe("unchecked");
    });
});

describe("verifySdJwtVcPresentation: bytes, keys and header members it does not take", () => {
    it("a disclosure that is not UTF-8 does not verify", async () => {
        const bytes = utf8ToBytes('["salt","note","?"]');
        bytes[bytes.indexOf("?".charCodeAt(0))] = 0xff;
        const d = b64UrlEncode(bytes);
        expect(await refusal(holding({ _sd: [digest(D_CLASS), digest(d)] }, [D_CLASS, d]))).toMatch(/not UTF-8/);
    });

    it.each(["__proto__", "constructor", "prototype"])("a key named %s in the clear, in the issuer's payload, the KB-JWT or a disclosed value, is unchecked", async (key) => {
        const odd = { nest: { [key]: 1 } };
        expect(await uncheckedReason(holding(odd))).toMatch(/does not read/);
        expect(await uncheckedReason(input(present(A.challenge, A.audience, { kbPayload: odd })))).toMatch(/does not read/);
        const d = disclosure("note", odd);
        expect(await uncheckedReason(holding({ _sd: [digest(D_CLASS), digest(d)] }, [D_CLASS, d]))).toMatch(/does not read/);
    });

    it("a header whose crit is null does not verify", async () => {
        expect(await refusal(input(present(A.challenge, A.audience, { issuerHeader: { crit: null } })))).toMatch(/critical/);
    });
});

describe("verifySdJwtVcPresentation: presentations that verify", () => {
    it("a list that holds an object, null and a text", async () => {
        expect(await kindOf(holding({ list: [{ a: 1 }, null, "x"] }))).toBe("verifies-against-request");
    });

    it("no disclosure at all", async () => {
        expect(await kindOf(holding({}, [], TYPE_ONLY))).toBe("verifies-against-request");
    });

    it.each([1_700_000_000, 1_700_000_200])("a nbf of %i, checked at 1700000200", async (nbf) => {
        expect(await kindOf(holding({ nbf }))).toBe("verifies-against-request");
    });
});
