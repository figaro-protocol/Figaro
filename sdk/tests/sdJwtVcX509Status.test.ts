/**
 * `sdJwtVcVerifier` over the two parts of SD-JWT VC this file adds to
 * `sdJwtVc.test.ts`: the Inline X.509 Certificates mechanism of
 * draft-ietf-oauth-sd-jwt-vc-28 § 2.5 (an `x5c` chain validated up to a
 * trust anchor the reader passes, RFC 7515 § 4.1.6, RFC 5280), and the
 * credential's status by the Token Status List draft
 * (draft-ietf-oauth-status-list-21, § 5.1, § 6.2, § 8.3).
 *
 * The test issues everything itself: a root, intermediates and end-entity
 * certificates written in DER (`x509Der.ts`), each also parsed and checked by
 * Node's own X.509 reader so that encoder is not the only judge of them; an
 * issuer JWT signed by the end-entity key; Status List Tokens whose lists
 * are compressed with Node's ZLIB. The registry entries are made under
 * standard names of this test, since the SDK registers none.
 */
import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { ed25519 } from "@noble/curves/ed25519";
import {
    checkPresentation,
    presentationChallenge,
    registerPresentationVerifier,
    sdJwtVcVerifier,
    type PresentationCheckInput,
} from "../src/index.js";
import { b64UrlEncode } from "../src/handoff/ecdh.js";
import type { PresentationRequestV1 } from "../src/clauses/index.js";
import { narrow } from "../../test/fixtures/narrow.js";
import { CHAIN_ID } from "./parties.js";
import {
    CONTRACT, D_CLASS, digest, HOLDER_JWK, HOLDER_SK, ISS, jwsEdDsa, jwsEs256, METADATA_URL, order, OVERFLOW, p256Jwk, refusal, serve, uncheckedReason, VCT,
} from "./sdJwtVcIssuer.js";
import { concatBytes as cat } from "./bytes.js";
import {
    b64, caExt, cert, INT, INT_KEY, type Key, LEAF, LEAF_KEY, leafSpec, nodeCert, NOW, p256Key, ROOT, ROOT_KEY, sanExt,
} from "./x509Der.js";

const RSA_SHA256 = "2a864886f70d01010b";
const OTHER_ROOT_KEY = p256Key();
const OTHER_ROOT = cert({ subject: "Other Root", issuer: "Other Root", key: OTHER_ROOT_KEY, signer: OTHER_ROOT_KEY, exts: [caExt()] });

// ── the credential ──

const ISSUER_KEY = p256Key(), FORGER_KEY = p256Key(), OTHER_KEY = p256Key();
const ED_LEAF_KEY: Key = { kind: "ed25519", sk: ed25519.utils.randomPrivateKey() };
const jws = (header: Record<string, unknown>, payload: object, key: Key): string =>
    key.kind === "p256" ? jwsEs256(header, payload, key.sk) : jwsEdDsa(header, payload, key.sk);

interface Issue { header?: Record<string, unknown>; payload?: Record<string, unknown>; key?: Key }
function present(at: { challenge: string; audience: string }, o: Issue = {}): string {
    const payload = { iss: ISS, vct: VCT, iat: 1_700_000_000, _sd: [digest(D_CLASS)], _sd_alg: "sha-256", cnf: { jwk: HOLDER_JWK }, ...o.payload };
    const issued = jws({ alg: "ES256", typ: "dc+sd-jwt", ...o.header }, payload, o.key ?? ISSUER_KEY);
    const body = `${issued}~${D_CLASS}~`;
    const kb = jws({ alg: "EdDSA", typ: "kb+jwt" }, { iat: 1_700_000_100, nonce: at.challenge, aud: at.audience, sd_hash: digest(body) }, { kind: "ed25519", sk: HOLDER_SK });
    return `${body}${kb}`;
}

const A = presentationChallenge(order(1n), CHAIN_ID, CONTRACT);
const QUERY = { id: "license", format: "dc+sd-jwt", meta: { vct_values: [VCT] }, claims: [{ path: ["license_class"], values: ["C"] }] };

const X509 = "test-sd-jwt-vc-x509";
const X509_EMPTY = "test-sd-jwt-vc-x509-no-anchor";
const X509_ED_ROOT = "test-sd-jwt-vc-x509-ed";
const KEYS = "test-sd-jwt-vc-keys";
const METADATA = "test-sd-jwt-vc-metadata";
registerPresentationVerifier(X509, sdJwtVcVerifier({ x509TrustAnchors: [ROOT] }));
registerPresentationVerifier(X509_EMPTY, sdJwtVcVerifier({ x509TrustAnchors: [] }));
registerPresentationVerifier(KEYS, sdJwtVcVerifier({ issuerKeys: async (iss) => iss === ISS ? { keys: [p256Jwk(ISSUER_KEY.sk, "k1")] } : undefined }));
registerPresentationVerifier(METADATA, sdJwtVcVerifier());

const input = (standard: string, text: string, over: Partial<PresentationCheckInput> = {}): PresentationCheckInput => {
    const request: PresentationRequestV1 = { holder: "seller", standard, issuers: [ISS], query: QUERY };
    return {
        request, presentation: { standard, presentation: text }, challenge: A.challenge, audience: A.audience,
        fetchJson: serve({ [METADATA_URL]: { issuer: ISS, jwks: { keys: [p256Jwk(ISSUER_KEY.sk, "k1")] } } }),
        now: NOW, ...over,
    };
};
const outcome = (i: PresentationCheckInput) => checkPresentation(i);
const x5c = (...ders: Uint8Array[]) => ({ x5c: ders.map(b64) });
const viaX509 = (chain: Uint8Array[], o: Issue = {}) => present(A, { key: LEAF_KEY, ...o, header: { ...x5c(...chain), ...o.header } });

describe("the test's own certificates, read by Node's X.509 reader", () => {
    it("each parses, and each is signed by the one above it", () => {
        expect(nodeCert(ROOT).verify(nodeCert(ROOT).publicKey)).toBe(true);
        expect(nodeCert(INT).verify(nodeCert(ROOT).publicKey)).toBe(true);
        expect(nodeCert(LEAF).verify(nodeCert(INT).publicKey)).toBe(true);
        expect(nodeCert(INT).ca).toBe(true);
        expect(nodeCert(LEAF).subjectAltName).toContain("URI:https://issuer.example");
        expect(nodeCert(LEAF).subjectAltName).toContain("DNS:issuer.example");
    });
});

describe("x5c (SD-JWT VC § 2.5): a chain that validates to an anchor the reader passed", () => {
    it("an end-entity certificate under an intermediate, the anchor not carried: verifies, issuer named by the bound iss", async () => {
        const shown = narrow(await outcome(input(X509, viaX509([LEAF, INT]))), "kind", "verifies-against-request");
        expect(shown.issuer).toBe(ISS);
    });

    it("the anchor carried at the chain's end verifies the same", async () => {
        expect((await outcome(input(X509, viaX509([LEAF, INT, ROOT])))).kind).toBe("verifies-against-request");
    });

    it("an iss bound by a dNSName alone verifies; an Ed25519 end-entity key with EdDSA verifies", async () => {
        const dnsLeaf = cert(leafSpec({ exts: [sanExt({ dns: ["issuer.example"] })] }));
        expect((await outcome(input(X509, viaX509([dnsLeaf, INT]))))).toMatchObject({ kind: "verifies-against-request", issuer: ISS });
        const edLeaf = cert(leafSpec({ key: ED_LEAF_KEY }));
        expect(nodeCert(edLeaf).verify(nodeCert(INT).publicKey)).toBe(true);
        expect((await outcome(input(X509, viaX509([edLeaf, INT], { key: ED_LEAF_KEY, header: { alg: "EdDSA" } }))))).toMatchObject({ kind: "verifies-against-request" });
    });

    it("an anchor that signs the end-entity certificate directly, with an Ed25519 root, verifies", async () => {
        const edRoot: Key = { kind: "ed25519", sk: ed25519.utils.randomPrivateKey() };
        const root = cert({ subject: "Ed Root", issuer: "Ed Root", key: edRoot, signer: edRoot, exts: [caExt()] });
        const leaf = cert(leafSpec({ issuer: "Ed Root", signer: edRoot }));
        expect(nodeCert(leaf).verify(nodeCert(root).publicKey)).toBe(true);
        registerPresentationVerifier(X509_ED_ROOT, sdJwtVcVerifier({ x509TrustAnchors: [root] }));
        expect((await outcome(input(X509_ED_ROOT, viaX509([leaf]))))).toMatchObject({ kind: "verifies-against-request" });
    });
});

describe("x5c: what does not verify", () => {
    it("an issuer JWT not signed by the end-entity certificate's key", async () => {
        expect(await refusal(input(X509, viaX509([LEAF, INT], { key: OTHER_KEY })))).toMatch(/end-entity certificate/);
    });

    it("a certificate outside its validity at the time of the check", async () => {
        const expired = cert(leafSpec({ notAfter: NOW - 1 }));
        expect(await refusal(input(X509, viaX509([expired, INT])))).toMatch(/outside its validity/);
        const early = cert(leafSpec({ notBefore: NOW + 1 }));
        expect(await refusal(input(X509, viaX509([early, INT])))).toMatch(/outside its validity/);
        const lateInt = cert({ subject: "Test Intermediate", issuer: "Test Root", key: INT_KEY, signer: ROOT_KEY, exts: [caExt(0)], notAfter: NOW - 1 });
        expect(await refusal(input(X509, viaX509([LEAF, lateInt])))).toMatch(/outside its validity/);
        // Both ends are inclusive (RFC 5280 § 4.1.2.5).
        const edge = cert(leafSpec({ notBefore: NOW, notAfter: NOW }));
        expect((await outcome(input(X509, viaX509([edge, INT])))).kind).toBe("verifies-against-request");
    });

    it("a certificate whose signature the one above it does not carry", async () => {
        const forged = cert(leafSpec({ signer: OTHER_KEY }));
        expect(await refusal(input(X509, viaX509([forged, INT])))).toMatch(/signature in the x5c chain does not verify/);
        const forgedInt = cert({ subject: "Test Intermediate", issuer: "Test Root", key: INT_KEY, signer: OTHER_KEY, exts: [caExt(0)] });
        expect(await refusal(input(X509, viaX509([LEAF, forgedInt])))).toMatch(/not signed by the trust anchor/);
    });

    it("an intermediate that is no CA, or stands above more intermediates than its pathLenConstraint allows", async () => {
        const notCa = cert({ subject: "Test Intermediate", issuer: "Test Root", key: INT_KEY, signer: ROOT_KEY });
        expect(await refusal(input(X509, viaX509([LEAF, notCa])))).toMatch(/no CA/);
        const upper = cert({ subject: "Upper", issuer: "Test Root", key: OTHER_KEY, signer: ROOT_KEY, exts: [caExt(0)] });
        const lower = cert({ subject: "Test Intermediate", issuer: "Upper", key: INT_KEY, signer: OTHER_KEY, exts: [caExt()] });
        expect(await refusal(input(X509, viaX509([LEAF, lower, upper])))).toMatch(/pathLenConstraint/);
        const upperFree = cert({ subject: "Upper", issuer: "Test Root", key: OTHER_KEY, signer: ROOT_KEY, exts: [caExt(1)] });
        expect((await outcome(input(X509, viaX509([LEAF, lower, upperFree])))).kind).toBe("verifies-against-request");
    });

    it("a chain out of order, an entry that is not base64 or not DER", async () => {
        expect(await refusal(input(X509, viaX509([INT, LEAF], { key: INT_KEY })))).toMatch(/not certified by the one that follows/);
        const bad = (entries: unknown) => present(A, { key: LEAF_KEY, header: { x5c: entries } });
        // A random key's base64url can hold no `-` or `_` and need no padding, and is then base64
        // too. This name's "??????" always encodes to a `_`, whatever the keys.
        const url = b64UrlEncode(cert(leafSpec({ exts: [sanExt({ dns: ["??????"] })] })));
        expect(url).toContain("_");
        expect(await refusal(input(X509, bad([url])))).toMatch(/not base64/);
        expect(await refusal(input(X509, bad([Buffer.from("not a certificate").toString("base64")])))).toMatch(/certificate/);
        expect(await refusal(input(X509, bad([])))).toMatch(/non-empty array/);
        expect(await refusal(input(X509, bad([b64(cat(LEAF, Uint8Array.from([0])))])))).toMatch(/bytes after/);
    });
});

describe("x5c: what is unchecked", () => {
    it("no anchor passed", async () => {
        expect(await uncheckedReason(input(X509_EMPTY, viaX509([LEAF, INT])))).toMatch(/no X.509 trust anchor/);
    });

    it("a chain that reaches none of the anchors", async () => {
        const stranger = cert(leafSpec({ issuer: "Other Root", signer: OTHER_ROOT_KEY }));
        expect(nodeCert(stranger).verify(nodeCert(OTHER_ROOT).publicKey)).toBe(true);
        expect(await uncheckedReason(input(X509, viaX509([stranger])))).toMatch(/reaches none of the trust anchors/);
        expect(await uncheckedReason(input(X509, viaX509([stranger, OTHER_ROOT])))).toMatch(/reaches none of the trust anchors/);
    });

    it("no time of check", async () => {
        expect(await uncheckedReason(input(X509, viaX509([LEAF, INT]), { now: undefined }))).toMatch(/no time of check/);
    });

    it("an iss no subjectAltName binds, or no iss: the issuer is the certificate's subject, which the outcome cannot name", async () => {
        expect(await uncheckedReason(input(X509, viaX509([LEAF, INT], { payload: { iss: "https://other.example" } })))).toMatch(/binds the iss/);
        const wildcard = cert(leafSpec({ exts: [sanExt({ dns: ["*.example"] })] }));
        expect(await uncheckedReason(input(X509, viaX509([wildcard, INT])))).toMatch(/binds the iss/);
        expect(await uncheckedReason(input(X509, viaX509([LEAF, INT], { payload: { iss: undefined } })))).toMatch(/names no iss/);
    });

    it("a certificate signed by an algorithm the verifier does not check (RSA)", async () => {
        const rsaSigned = cert(leafSpec({ alg: RSA_SHA256 }));
        expect(await uncheckedReason(input(X509, viaX509([rsaSigned, INT])))).toMatch(/algorithm this verifier does not check/);
    });

    it("a reader whose policy is X.509 and a credential with no x5c", async () => {
        expect(await uncheckedReason(input(X509, present(A)))).toMatch(/carries no x5c/);
    });

    it("the metadata policy does not read x5c (§ 7.3): with iss it verifies by metadata; with no iss it is unchecked", async () => {
        // The x5c chain names another key than the one that signs, which the metadata publishes: x5c plays no part.
        expect((await outcome(input(METADATA, present(A, { header: x5c(LEAF, INT) })))).kind).toBe("verifies-against-request");
        expect(await uncheckedReason(input(METADATA, present(A, { header: x5c(LEAF, INT), payload: { iss: undefined } })))).toMatch(/no X.509 trust anchors/);
    });

    it("a builder that passes both policies, or an anchor that is not DER, is refused at construction", () => {
        expect(() => sdJwtVcVerifier({ x509TrustAnchors: [ROOT], issuerKeys: async () => undefined })).toThrow(/not both/);
        expect(() => sdJwtVcVerifier({ x509TrustAnchors: [Uint8Array.from([1, 2, 3])] })).toThrow();
    });
});

// ── status (Token Status List) ──

const STATUS_URI = "https://issuer.example/statuslists/1";
/** A Status List Token (§ 5.1) over `values`, each `bits` wide. */
function statusToken(values: number[], o: { bits?: 1 | 2 | 4 | 8; header?: Record<string, unknown>; payload?: Record<string, unknown>; key?: Key } = {}): string {
    const width = o.bits ?? 2;
    const bytes = new Uint8Array(Math.ceil((values.length * width) / 8));
    values.forEach((v, i) => { bytes[Math.floor((i * width) / 8)]! |= v << ((i * width) % 8); });
    const lst = b64UrlEncode(deflateSync(bytes, { level: 9 }));
    return jws({ alg: "ES256", typ: "statuslist+jwt", kid: "k1", ...o.header },
        { sub: STATUS_URI, iat: 1_700_000_150, exp: 1_800_000_000, ttl: 43200, status_list: { bits: width, lst }, ...o.payload }, o.key ?? ISSUER_KEY);
}
const LIST = [0, 1, 2, 3, 0, 0, 0, 0];
const withStatus = (idx: unknown, o: Issue = {}) => present(A, { ...o, payload: { status: { status_list: { idx, uri: STATUS_URI } }, ...o.payload } });
const texts = (docs: Record<string, string>) => async (uri: string) => {
    if (!Object.prototype.hasOwnProperty.call(docs, uri)) throw new Error(`no token at ${uri}`);
    return docs[uri]!;
};
const fetchStatus = (token: string) => ({ fetchText: texts({ [STATUS_URI]: token }) });

describe("status: an entry that is VALID", () => {
    it("verifies, under issuer metadata and under a builder's keys, and the outcome carries the token's iat", async () => {
        for (const standard of [METADATA, KEYS]) {
            const shown = narrow(await outcome(input(standard, withStatus(0), fetchStatus(statusToken(LIST)))), "kind", "verifies-against-request");
            expect(shown.statusAt).toBe(1_700_000_150);
        }
        expect((await outcome(input(METADATA, withStatus(4), fetchStatus(`${statusToken(LIST)}\n`)))).kind).toBe("verifies-against-request");
    });

    it("a request's maxStatusAge is held against that iat", async () => {
        const fresh = input(METADATA, withStatus(0), fetchStatus(statusToken(LIST)));
        expect((await outcome({ ...fresh, request: { ...fresh.request, maxStatusAge: 60 } })).kind).toBe("verifies-against-request");
        expect(await refusal({ ...fresh, request: { ...fresh.request, maxStatusAge: 10 } })).toMatch(/older than/);
    });

    it("under the X.509 policy, a token signed by the end-entity key, with or without the same x5c, verifies", async () => {
        const text = viaX509([LEAF, INT], { payload: { status: { status_list: { idx: 0, uri: STATUS_URI } } } });
        expect((await outcome(input(X509, text, fetchStatus(statusToken(LIST, { key: LEAF_KEY }))))).kind).toBe("verifies-against-request");
        expect((await outcome(input(X509, text, fetchStatus(statusToken(LIST, { key: LEAF_KEY, header: x5c(LEAF, INT) })))))).toMatchObject({ kind: "verifies-against-request" });
    });
});

describe("status: what does not verify", () => {
    it("an entry INVALID, SUSPENDED or application-specific", async () => {
        expect(await refusal(input(METADATA, withStatus(1), fetchStatus(statusToken(LIST))))).toMatch(/is INVALID \(0x01\)/);
        expect(await refusal(input(METADATA, withStatus(2), fetchStatus(statusToken(LIST))))).toMatch(/is SUSPENDED \(0x02\)/);
        expect(await refusal(input(METADATA, withStatus(3), fetchStatus(statusToken(LIST))))).toMatch(/application-specific \(0x03\)/);
    });

    it("an index beyond the list (§ 8.3 step 6)", async () => {
        expect(await refusal(input(METADATA, withStatus(8), fetchStatus(statusToken(LIST))))).toMatch(/beyond the status list/);
    });

    it("a status_list reference that breaks § 6.2, or a status that is not an object", async () => {
        for (const idx of [-1, 1.5, "0"]) expect(await refusal(input(METADATA, withStatus(idx), fetchStatus(statusToken(LIST))))).toMatch(/status_list is not/);
        expect(await refusal(input(METADATA, present(A, { payload: { status: { status_list: { idx: 0 } } } }), fetchStatus(statusToken(LIST))))).toMatch(/status_list is not/);
        expect(await refusal(input(METADATA, present(A, { payload: { status: "revoked" } }), fetchStatus(statusToken(LIST))))).toMatch(/not a JSON object/);
    });
});

describe("status: where no statement can be made, unchecked", () => {
    it("no fetchText, or a fetch that fails", async () => {
        expect(await uncheckedReason(input(METADATA, withStatus(0)))).toMatch(/no fetchText/);
        expect(await uncheckedReason(input(METADATA, withStatus(0), { fetchText: texts({}) }))).toMatch(/could not be read/);
    });

    it("a token not signed under the issuer's key", async () => {
        expect(await uncheckedReason(input(METADATA, withStatus(0), fetchStatus(statusToken(LIST, { key: FORGER_KEY }))))).toMatch(/signature does not verify/);
        const text = viaX509([LEAF, INT], { payload: { status: { status_list: { idx: 0, uri: STATUS_URI } } } });
        expect(await uncheckedReason(input(X509, text, fetchStatus(statusToken(LIST, { key: OTHER_KEY }))))).toMatch(/signature does not verify/);
        const otherLeaf = cert(leafSpec({ key: OTHER_KEY }));
        expect(await uncheckedReason(input(X509, text, fetchStatus(statusToken(LIST, { key: OTHER_KEY, header: x5c(otherLeaf, INT) }))))).toMatch(/end-entity certificate other than/);
    });

    it("a token whose sub is another list, that is expired, has no iat, or whose typ is not statuslist+jwt", async () => {
        expect(await uncheckedReason(input(METADATA, withStatus(0), fetchStatus(statusToken(LIST, { payload: { sub: "https://issuer.example/statuslists/2" } }))))).toMatch(/sub is not/);
        expect(await uncheckedReason(input(METADATA, withStatus(0), fetchStatus(statusToken(LIST, { payload: { exp: NOW } }))))).toMatch(/exp/);
        expect(await uncheckedReason(input(METADATA, withStatus(0), fetchStatus(statusToken(LIST, { payload: { iat: undefined } }))))).toMatch(/no iat/);
        expect(await uncheckedReason(input(METADATA, withStatus(0), fetchStatus(statusToken(LIST, { header: { typ: "JWT" } }))))).toMatch(/typ/);
    });

    it("a token with an expiry and no time of check", async () => {
        // The credential has no exp, so only the status token needs the time.
        expect(await uncheckedReason(input(METADATA, withStatus(0), { ...fetchStatus(statusToken(LIST)), now: undefined }))).toMatch(/status list token states exp/);
    });

    it("a token that is not a JWT (a CWT's bytes as hex), or whose list does not decompress", async () => {
        expect(await uncheckedReason(input(METADATA, withStatus(0), fetchStatus("d2845820a2012610")))).toMatch(/no statement/);
        const broken = jws({ alg: "ES256", typ: "statuslist+jwt", kid: "k1" }, { sub: STATUS_URI, iat: 1_700_000_150, status_list: { bits: 1, lst: "AAAA" } }, ISSUER_KEY);
        expect(await uncheckedReason(input(METADATA, withStatus(0), fetchStatus(broken)))).toMatch(/ZLIB/);
    });

    it("a status of another mechanism than status_list", async () => {
        expect(await uncheckedReason(input(METADATA, present(A, { payload: { status: { other_mechanism: {} } } })))).toMatch(/other than status_list/);
    });

    it("a credential that fails before its status is never fetched (§ 8.3)", async () => {
        let fetched = 0;
        const fetchText = async () => { fetched++; return statusToken(LIST); };
        expect((await outcome(input(METADATA, withStatus(0, { key: FORGER_KEY }), { fetchText }))).kind).toBe("does-not-verify");
        expect(fetched).toBe(0);
    });
});

describe("status: the token's kid picks among the issuer's keys", () => {
    const signers = { k0: p256Key(), k1: ISSUER_KEY, k2: p256Key() };
    // The third key is published a second time under a kid that is a list.
    const keys = [...Object.entries(signers).map(([kid, k]) => p256Jwk(k.sk, kid)), { ...p256Jwk(FORGER_KEY.sk, "k1"), kid: ["k1"] }];
    const check = (kid: unknown, key: Key) => input(METADATA, withStatus(0), {
        ...fetchStatus(statusToken(LIST, { header: { kid }, key })), fetchJson: serve({ [METADATA_URL]: { issuer: ISS, jwks: { keys } } }),
    });

    it.each([
        { kid: "k0", by: "k1", key: signers.k1 },
        { kid: "k1", by: "k0", key: signers.k0 },
        { kid: "k1", by: "k2", key: signers.k2 },
        { kid: "k2", by: "k1", key: signers.k1 },
        { kid: "k1", by: "the key of kid [\"k1\"]", key: FORGER_KEY },
    ])("kid $kid signed by $by is unchecked", async ({ kid, key }) => {
        expect(await uncheckedReason(check(kid, key))).toMatch(/signature does not verify/);
    });

    it.each([undefined, 7])("a token whose kid is %s, signed by a published key, verifies", async (kid) => {
        expect((await outcome(check(kid, signers.k2))).kind).toBe("verifies-against-request");
    });
});

describe("status: more tokens and claims", () => {
    const check = (token: string) => input(METADATA, withStatus(0), fetchStatus(token));

    it.each(["https://issuer.example/statuslists/0", undefined, [STATUS_URI]])("a token whose sub is %j is unchecked", async (sub) => {
        expect(await uncheckedReason(check(statusToken(LIST, { payload: { sub } })))).toMatch(/sub is not/);
    });

    it.each([undefined, "zz", ["statuslist+jwt"]])("a token whose typ is %j is unchecked", async (typ) => {
        expect(await uncheckedReason(check(statusToken(LIST, { header: { typ } })))).toMatch(/typ/);
    });

    it("a token whose iat is 1e999 is unchecked", async () => {
        expect(await uncheckedReason(check(statusToken(LIST, { payload: { iat: OVERFLOW } })))).toMatch(/no iat/);
    });

    it("a credential whose status is null does not verify", async () => {
        expect(await refusal(input(METADATA, present(A, { payload: { status: null } })))).toMatch(/not a JSON object/);
    });

    it.each([5, ""])("a status_list whose uri is %j does not verify, though the fetch answers it", async (uri) => {
        const text = present(A, { payload: { status: { status_list: { idx: 0, uri } } } });
        const fetchText = async () => statusToken(LIST, { payload: { sub: uri } });
        expect(await refusal(input(METADATA, text, { fetchText }))).toMatch(/status_list is not/);
    });

    it("under the X.509 policy, a token whose x5c is null is unchecked", async () => {
        const text = viaX509([LEAF, INT], { payload: { status: { status_list: { idx: 0, uri: STATUS_URI } } } });
        expect(await uncheckedReason(input(X509, text, fetchStatus(statusToken(LIST, { key: LEAF_KEY, header: { x5c: null } }))))).toMatch(/no statement/);
    });

    it("under the X.509 policy, an empty iss that a subjectAltName carries is unchecked", async () => {
        const leaf = cert(leafSpec({ exts: [sanExt({ uris: [""] })] }));
        expect(await uncheckedReason(input(X509, viaX509([leaf, INT], { payload: { iss: "" } })))).toMatch(/names no iss/);
    });
});
