/**
 * The worked examples of RFC 9901, "Selective Disclosure for JSON Web Tokens"
 * (Standards Track), run through the SDK's SD-JWT code. The fixture
 * `fixtures/sd-jwt-rfc9901-examples.json` holds the strings copied from the
 * RFC's text, each with the section it comes from; the issuer key is the
 * one of § A.5, and the holder key is the example credentials' `cnf.jwk`.
 *
 *   - § 4.2.1, § 4.2.2, § 4.2.3: a disclosure's contents and its digest.
 *   - § 5.1: each disclosure's digest, and the issuer JWT's ES256 signature.
 *   - § 5.2: the Key Binding JWT's payload and signature, its `sd_hash`, and
 *     the Processed SD-JWT Payload the RFC states.
 *   - § A.3: the SD-JWT VC example (`typ` `dc+sd-jwt`, a recursive
 *     disclosure under `age_equal_or_over`) through the whole verifier, with
 *     the RFC's nonce and audience in place of an order's challenge.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { b64UrlDecode } from "../src/handoff/ecdh.js";
import { jwsVerifies, processedSdJwtPayload, readCompactJws, sdJwtDigest, sdJwtVcVerifier, verifySdJwtVcPresentation } from "../src/sdJwtVc.js";
import type { PresentationCheckInput } from "../src/index.js";
import { narrow } from "../../test/fixtures/narrow.js";

interface Fixture {
    issuerKey: { cites: string; jwk: Record<string, unknown> };
    objectDisclosure: { disclosure: string; contents: unknown[]; digest: string; variants: string[] };
    arrayDisclosure: { disclosure: string; contents: unknown[]; digest: string };
    example: {
        disclosures: { digest: string; disclosure: string }[];
        issuerJwt: string;
        sdJwt: string;
        presentation: string;
        kbPayload: Record<string, unknown>;
        processedPayload: Record<string, unknown>;
    };
    sdJwtVc: { issuedSdJwt: string; presentation: string; kbPayload: Record<string, unknown>; processedPayload: Record<string, unknown> };
}
const F = JSON.parse(readFileSync(path.resolve(__dirname, "fixtures/sd-jwt-rfc9901-examples.json"), "utf8")) as Fixture;
const json = (b64: string): unknown => JSON.parse(new TextDecoder().decode(b64UrlDecode(b64)));

/** A presentation's parts: issuer JWT, disclosures, Key Binding JWT. */
function split(text: string) {
    const parts = text.split("~");
    return { issuer: parts[0]!, disclosures: parts.slice(1, -1), kb: parts[parts.length - 1]!, prefix: text.slice(0, text.lastIndexOf("~") + 1) };
}

describe("RFC 9901 § 4.2: disclosures and their digests", () => {
    it("§ 4.2.1 and § 4.2.3: the object property disclosure decodes to its contents and digests to the stated value", () => {
        expect(json(F.objectDisclosure.disclosure)).toEqual(F.objectDisclosure.contents);
        expect(sdJwtDigest(F.objectDisclosure.disclosure)).toBe(F.objectDisclosure.digest);
    });

    it("§ 4.2.1: each variant encodes the same claim, and digests differently, since the digest is over the encoded text", () => {
        for (const v of F.objectDisclosure.variants) {
            expect(json(v)).toEqual(F.objectDisclosure.contents);
            expect(sdJwtDigest(v)).not.toBe(F.objectDisclosure.digest);
        }
    });

    it("§ 4.2.2 and § 4.2.4.2: the array element disclosure digests to the value the example array carries", () => {
        expect(json(F.arrayDisclosure.disclosure)).toEqual(F.arrayDisclosure.contents);
        expect(sdJwtDigest(F.arrayDisclosure.disclosure)).toBe(F.arrayDisclosure.digest);
        expect(processedSdJwtPayload({ nationalities: ["DE", { "...": F.arrayDisclosure.digest }, "US"] }, [F.arrayDisclosure.disclosure]))
            .toEqual({ nationalities: ["DE", "FR", "US"] });
        expect(processedSdJwtPayload({ nationalities: ["DE", { "...": F.arrayDisclosure.digest }, "US"] }, []))
            .toEqual({ nationalities: ["DE", "US"] });
    });
});

describe("RFC 9901 § 5: the example SD-JWT and its presentation", () => {
    it("§ 5.1: every disclosure digests to the value the RFC lists, and the SD-JWT is the issuer JWT followed by each disclosure and a ~", () => {
        expect(F.example.disclosures).toHaveLength(10);
        for (const d of F.example.disclosures) expect(sdJwtDigest(d.disclosure)).toBe(d.digest);
        expect(F.example.sdJwt).toBe(`${F.example.issuerJwt}~${F.example.disclosures.map((d) => `${d.disclosure}~`).join("")}`);
    });

    it("§ 5.1 and § A.5: the issuer JWT's ES256 signature verifies under the example key, and not under the holder's", () => {
        const jws = readCompactJws(F.example.issuerJwt, "the issuer JWT");
        expect(jws.header).toEqual({ alg: "ES256", typ: "example+sd-jwt" });
        expect(jwsVerifies(jws, F.issuerKey.jwk, "the issuer JWT")).toBe(true);
        const cnf = jws.payload.cnf as { jwk: Record<string, unknown> };
        expect(jwsVerifies(jws, cnf.jwk, "the issuer JWT")).toBe(false);
    });

    it("§ 5.2: the Key Binding JWT carries the stated payload, is signed by cnf.jwk, and its sd_hash is the digest of the presentation before it", () => {
        const p = split(F.example.presentation);
        expect(p.issuer).toBe(F.example.issuerJwt);
        expect(p.disclosures).toHaveLength(4);
        const kb = readCompactJws(p.kb, "the Key Binding JWT");
        expect(kb.header).toEqual({ alg: "ES256", typ: "kb+jwt" });
        expect(kb.payload).toEqual(F.example.kbPayload);
        const issued = readCompactJws(p.issuer, "the issuer JWT");
        expect(jwsVerifies(kb, (issued.payload.cnf as { jwk: Record<string, unknown> }).jwk, "the Key Binding JWT")).toBe(true);
        expect(jwsVerifies(kb, F.issuerKey.jwk, "the Key Binding JWT")).toBe(false);
        expect(sdJwtDigest(p.prefix)).toBe(F.example.kbPayload.sd_hash);
    });

    it("§ 5.2: the processed payload is the one the RFC states", () => {
        const p = split(F.example.presentation);
        const issued = readCompactJws(p.issuer, "the issuer JWT");
        expect(processedSdJwtPayload(issued.payload, p.disclosures)).toEqual(F.example.processedPayload);
    });

    it("§ 5.1: the issued SD-JWT, with every disclosure, processes; a disclosure dropped from it is a hidden claim, an added one is refused", () => {
        const p = split(F.example.sdJwt);
        const issued = readCompactJws(p.issuer, "the issuer JWT");
        expect(processedSdJwtPayload(issued.payload, p.disclosures)).toMatchObject({ email: "johndoe@example.com", nationalities: ["US", "DE"] });
        expect(processedSdJwtPayload(issued.payload, p.disclosures.slice(1))).not.toHaveProperty("given_name");
        expect(() => processedSdJwtPayload(issued.payload, [...p.disclosures, F.objectDisclosure.disclosure])).toThrow(/referenced by no digest/);
    });

    it("§ 5: the SD-JWT VC verifier refuses the example, whose typ example+sd-jwt is not dc+sd-jwt", async () => {
        const verifier = sdJwtVcVerifier({ issuerKeys: async () => ({ keys: [F.issuerKey.jwk] }) });
        await expect(verifier(vcInput(F.example.presentation, "https://issuer.example.com"))).rejects.toThrow(/typ/);
    });
});

const VC_ISS = "https://pid-issuer.bund.de.example";
const VC_QUERY = {
    id: "pid", format: "dc+sd-jwt", meta: { vct_values: ["urn:eudi:pid:de:1"] },
    claims: [{ path: ["age_equal_or_over", "18"], values: [true] }, { path: ["nationalities", null], values: ["DE"] }],
};
function vcInput(text: string, iss = VC_ISS, now = 1_800_000_000): PresentationCheckInput {
    return {
        request: { holder: "seller", standard: "test", issuers: [iss], query: VC_QUERY },
        presentation: { standard: "test", presentation: text },
        // The RFC's nonce and audience stand where an order's challenge and audience would.
        challenge: "1234567890" as Hex, audience: "https://verifier.example.org",
        fetchJson: async (uri) => {
            if (uri === `${VC_ISS}/.well-known/jwt-vc-issuer`) return { issuer: VC_ISS, jwks: { keys: [F.issuerKey.jwk] } };
            throw new Error(`no document at ${uri}`);
        },
        now,
    };
}

describe("RFC 9901 § A.3: the SD-JWT VC example through the whole verifier", () => {
    it("the presentation verifies, by the issuer's metadata read through fetchJson, and shows the processed payload the RFC states", async () => {
        const shown = narrow(await verifySdJwtVcPresentation(vcInput(F.sdJwtVc.presentation)), "kind", "shown");
        expect(shown.issuer).toBe(VC_ISS);
        expect(shown.disclosed).toEqual(F.sdJwtVc.processedPayload);
        expect(sdJwtDigest(split(F.sdJwtVc.presentation).prefix)).toBe(F.sdJwtVc.kbPayload.sd_hash);
        expect(readCompactJws(split(F.sdJwtVc.presentation).kb, "kb").payload).toEqual(F.sdJwtVc.kbPayload);
    });

    it("the issued SD-JWT, every disclosure given, rebuilds the recursive disclosures under age_equal_or_over and place_of_birth", () => {
        const p = split(F.sdJwtVc.issuedSdJwt);
        const claims = processedSdJwtPayload(readCompactJws(p.issuer, "the issuer JWT").payload, p.disclosures);
        expect(claims.age_equal_or_over).toEqual({ 12: true, 14: true, 16: true, 18: true, 21: true, 65: false });
        expect(claims.place_of_birth).toEqual({ locality: "Berlin", country: "DE" });
        expect(claims.address).toEqual({ street_address: "Heidestraße 17", locality: "Köln", postal_code: "51147", country: "DE" });
    });

    it("the same presentation does not verify for another nonce or audience, or after its exp", async () => {
        await expect(verifySdJwtVcPresentation({ ...vcInput(F.sdJwtVc.presentation), challenge: "1234567891" as Hex })).rejects.toThrow(/nonce/);
        await expect(verifySdJwtVcPresentation({ ...vcInput(F.sdJwtVc.presentation), audience: "https://verifier.example.com" })).rejects.toThrow(/aud/);
        await expect(verifySdJwtVcPresentation(vcInput(F.sdJwtVc.presentation, VC_ISS, 1_883_000_000))).rejects.toThrow(/exp/);
    });

    it("a query the example does not answer does not verify: a value it does not disclose, or a claim it hides", async () => {
        const i = vcInput(F.sdJwtVc.presentation);
        const ask = (claims: unknown[]) => ({ ...i, request: { ...i.request, query: { ...VC_QUERY, claims } } });
        await expect(verifySdJwtVcPresentation(ask([{ path: ["age_equal_or_over", "65"], values: [false] }]))).rejects.toThrow(/answers no claim/);
        await expect(verifySdJwtVcPresentation(ask([{ path: ["given_name"] }]))).rejects.toThrow(/answers no claim/);
    });
});
