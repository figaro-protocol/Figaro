/**
 * `x509.ts` read directly: certificates and chains it must refuse, and good
 * ones it must not. `sdJwtVcX509Status.test.ts` holds what the SD-JWT VC
 * verifier says about a presentation that carries such a chain.
 */
import { describe, expect, it } from "vitest";
import { p256 } from "@noble/curves/p256";
import { ed25519 } from "@noble/curves/ed25519";
import { certificateBindsIssuer, readCertificate, validateCertificatePath, X509Unchecked } from "../src/x509.js";
import { ISS } from "./sdJwtVcIssuer.js";
import {
    ascii, caExt, cert, type CertSpec, ecKey, ecSpki, ext, INT, INT_KEY, type Key, leafSpec, nodeCert, type NodeKey, NOW,
    p256Key, ROOT, ROOT_KEY, rsaKey, sanExt, seq, tlv,
} from "./x509Der.js";

/** The path check of `chain` against `anchors` at `NOW`, to be run by `expect`. */
const validating = (chain: Uint8Array[], anchors: Uint8Array[] = [ROOT]) =>
    () => validateCertificatePath(chain.map(readCertificate), anchors.map(readCertificate), NOW);
const read = (spec: CertSpec) => readCertificate(cert(spec));
/** A self-signed certificate of `key` under `subject`, to pass as an anchor. */
const selfSigned = (subject: string, key: Key | NodeKey) => cert({ subject, issuer: subject, key, signer: key, exts: [caExt()] });

const STRANGER = p256Key();
const edKey = (): Key => ({ kind: "ed25519", sk: ed25519.utils.randomPrivateKey() });
const BOOL = (value: number) => tlv(0x01, Uint8Array.from([value]));
const basicConstraints = (...parts: Uint8Array[]) => ext("551d13", true, seq(...parts));

describe("an anchor carried in x5c must have signed the certificate below it", () => {
    const selfMade = (issuer: string) => cert(leafSpec({ issuer, key: STRANGER, signer: STRANGER }));

    it.each([
        ["a self-made certificate that names the anchor as its issuer", () => [selfMade("Test Root")]],
        ["a self-made certificate under another issuer name", () => [selfMade("Somebody")]],
        ["a certificate the anchor's key signed under another issuer name", () => [cert(leafSpec({ issuer: "Somebody", signer: ROOT_KEY }))]],
        ["a self-made chain of two", () => [
            cert(leafSpec({ signer: STRANGER })),
            cert({ subject: "Test Intermediate", issuer: "Test Root", key: STRANGER, signer: STRANGER, exts: [caExt(0)] }),
        ]],
    ])("refuses %s", (_what, below) => {
        expect(validating([...below(), ROOT])).toThrow(/not signed by it/);
    });
});

describe("a certificate that is no CA signs no other", () => {
    /** An end-entity certificate under `holder`, which the root signed with `exts`. */
    const under = (exts: Uint8Array[]) => [
        cert(leafSpec({ issuer: "Holder", signer: STRANGER })),
        cert({ subject: "Holder", issuer: "Test Root", key: STRANGER, signer: ROOT_KEY, exts }),
    ];

    it.each([
        ["an empty basicConstraints", basicConstraints()],
        ["cA written out as FALSE", basicConstraints(BOOL(0))],
        // Netscape's arc: its id sorts above basicConstraints'.
        ["another extension whose value is SEQUENCE { TRUE }", ext("6086480186f8420101", false, seq(BOOL(0xff)))],
    ])("refuses the signature of a certificate with %s", (_what, extension) => {
        expect(validating(under([extension]))).toThrow(/no CA/);
    });

    it("a CA stays one with an authority key identifier after its basicConstraints", () => {
        const authorityKeyId = ext("551d23", false, seq(tlv(0x80, new Uint8Array(20))));
        expect(validating(under([caExt(), authorityKeyId]))).not.toThrow();
    });
});

describe("a signature of another kind than the anchor's key does not verify", () => {
    const edRootKey = edKey();
    const edRoot = selfSigned("Ed Root", edRootKey);

    it.each([
        ["an Ed25519 signature named under a P-256 anchor", () => ({ signer: edKey(), issuer: "Test Root" }), ROOT],
        ["an ECDSA signature named under an Ed25519 anchor", () => ({ signer: p256Key(), issuer: "Ed Root" }), edRoot],
        ["an Ed25519 signature of 40 octets", () => ({ signer: edRootKey, issuer: "Ed Root", signature: new Uint8Array(40) }), edRoot],
    ] as const)("%s", (_what, over, anchor) => {
        expect(validating([cert(leafSpec(over()))], [anchor])).toThrow(/not signed by the trust anchor/);
    });
});

describe("subjectAltName binds an iss through a URI or DNS name of the subject, and through nothing else", () => {
    const names = (id: string, ...entries: [tag: number, text: string][]) =>
        ext(id, false, seq(...entries.map(([tag, text]) => tlv(tag, ascii(text)))));
    const SAN = "551d11", RFC822 = 0x81, DNS = 0x82, URI = 0x86, IP = 0x87, REGISTERED_ID = 0x88;

    it.each([
        ["a DNS name that sorts after the iss's host", names(SAN, [DNS, "zz.example"])],
        ["an e-mail entry holding the iss", names(SAN, [RFC822, ISS])],
        ["an IP address entry holding the iss", names(SAN, [IP, ISS])],
        ["a registered id entry holding the iss", names(SAN, [REGISTERED_ID, ISS])],
        ["an e-mail entry holding the host", names(SAN, [RFC822, "issuer.example"])],
        ["a URI entry holding the bare host", names(SAN, [URI, "issuer.example"])],
        ["the issuer's alternative names (issuerAltName)", names("551d12", [DNS, "issuer.example"], [URI, ISS])],
    ])("binds nothing by %s", (_what, extension) => {
        expect(certificateBindsIssuer(read(leafSpec({ exts: [extension] })), ISS)).toBe(false);
    });

    const keyUsage = ext("551d0f", true, tlv(0x03, Uint8Array.from([7, 0x80])));
    const subjectKeyId = ext("551d0e", false, tlv(0x04, new Uint8Array(20)));
    const authorityKeyId = ext("551d23", false, seq(tlv(0x80, new Uint8Array(20))));

    it.each([
        ["a URI alone", [sanExt({ uris: [ISS] })]],
        ["a URI, beside keyUsage and both key identifiers", [keyUsage, subjectKeyId, authorityKeyId, sanExt({ uris: [ISS] })]],
    ])("a certificate that names its issuer by %s verifies and binds it", (_what, exts) => {
        const leaf = cert(leafSpec({ exts }));
        expect(validating([leaf, INT])).not.toThrow();
        expect(certificateBindsIssuer(readCertificate(leaf), ISS)).toBe(true);
    });
});

describe("a good signature or key is not refused", () => {
    it("an ECDSA signature whose s is above half the order verifies", () => {
        const leaf = cert(leafSpec({ highS: true }));
        expect(p256.Signature.fromDER(readCertificate(leaf).signature).hasHighS()).toBe(true);
        expect(validating([leaf, INT])).not.toThrow();
    });

    it.each(["prime256v1", "secp384r1", "secp521r1"].flatMap((curve) => (["sha256", "sha384", "sha512"] as const).map((hash) => [curve, hash] as const)))(
        "a chain whose anchor and intermediate sign on %s with %s verifies",
        (curve, hash) => {
            const rootKey = ecKey(curve, hash), intKey = ecKey(curve, hash);
            const root = selfSigned("Curve Root", rootKey);
            const int = cert({ subject: "Test Intermediate", issuer: "Curve Root", key: intKey, signer: rootKey, exts: [caExt(0)] });
            const leaf = cert(leafSpec({ signer: intKey }));
            expect(nodeCert(leaf).verify(nodeCert(int).publicKey)).toBe(true);
            expect(validating([leaf, int], [root])).not.toThrow();
        },
    );
});

describe("a key this reader does not read leaves a signature unchecked", () => {
    it.each([["RSA", rsaKey], ["secp256k1", () => ecKey("secp256k1")]] as const)("an intermediate and an anchor with a key of the kind %s", (_what, makeKey) => {
        const other = makeKey();
        const int = cert({ subject: "Test Intermediate", issuer: "Test Root", key: other, signer: ROOT_KEY, exts: [caExt(0)] });
        // Named ECDSA with SHA-256, so that the key is what is not read.
        const leaf = cert(leafSpec({ signer: INT_KEY }));
        expect(validating([leaf, int])).toThrow(X509Unchecked);
        expect(validating([leaf], [selfSigned("Test Intermediate", other)])).toThrow(X509Unchecked);
    });

    it.each([
        ["P-192, which sorts below P-256", "2a8648ce3d030101"],
        ["secp256k1, which sorts below P-384", "2b8104000a"],
        ["sect571k1, which sorts above P-521", "2b81040026"],
    ])("a key on %s is read as none of the three curves", (_what, curve) => {
        expect(read(leafSpec({ spki: ecSpki(curve, new Uint8Array(65).fill(4)) })).key).toEqual({ kind: "other" });
    });
});

describe("pathLenConstraint", () => {
    const limited = (...octets: number[]) => basicConstraints(BOOL(0xff), tlv(0x02, Uint8Array.from(octets)));

    it("a CA allowed more intermediates than the chain has is accepted", () => {
        const int = cert({ subject: "Test Intermediate", issuer: "Test Root", key: INT_KEY, signer: ROOT_KEY, exts: [caExt(1)] });
        expect(validating([cert(leafSpec()), int])).not.toThrow();
    });

    it.each([
        [[0x01, 0x00], 256],
        [[0x00, 0x00, 0x00, 0x01], 1],
    ])("the octets %j read as %i", (octets, pathLen) => {
        expect(read(leafSpec({ exts: [limited(...octets)] })).basicConstraints).toEqual({ cA: true, pathLen });
    });

    it.each([
        ["a negative one", [0xff]],
        ["one of five octets", [0x00, 0x00, 0x00, 0x00, 0x01]],
    ])("refuses %s", (_what, octets) => {
        expect(() => read(leafSpec({ exts: [limited(...octets)] }))).toThrow(/pathLenConstraint is malformed/);
    });
});

describe("the validity times", () => {
    const UTC = 0x17, GENERALIZED = 0x18;
    const time = (tag: number, text: string) => tlv(tag, ascii(text));

    it.each([["500101000000Z"], ["510101000000Z"]])("a certificate whose notAfter is the UTCTime %s ended last century", (text) => {
        expect(validating([cert(leafSpec({ notAfter: time(UTC, text) })), INT])).toThrow(/outside its validity/);
    });

    it.each([["990101000000Z", 1999], ["500101000000Z", 1950]])("a notBefore of the UTCTime %s is in %i", (text, year) => {
        expect(read(leafSpec({ notBefore: time(UTC, text) })).notBefore).toBe(Date.UTC(year, 0, 1) / 1000);
    });

    it("the last second of a year, at hour 23, minute 59 and second 59, is read", () => {
        expect(read(leafSpec({ notAfter: time(GENERALIZED, "20301231235959Z") })).notAfter).toBe(Date.UTC(2030, 11, 31, 23, 59, 59) / 1000);
    });

    it.each([
        ["month 00", "20300001000000Z"],
        ["month 13", "20301301000000Z"],
        ["30 February", "20300230000000Z"],
        ["hour 24", "20300101240000Z"],
        ["minute 60", "20300101006000Z"],
        ["second 60", "20300101000060Z"],
    ])("refuses a time that does not exist: %s", (_what, text) => {
        expect(() => read(leafSpec({ notAfter: time(GENERALIZED, text) }))).toThrow(/does not exist/);
    });

    it.each([
        ["notBefore", 0x16, "200101000000Z"],
        ["notAfter", 0x16, "20300101000000Z"],
        ["notAfter", 0x19, "20300101000000Z"],
    ] as const)("refuses a %s under tag %i, which is no time type", (field, tag, text) => {
        expect(() => read(leafSpec({ [field]: time(tag, text) }))).toThrow(/not a UTCTime or GeneralizedTime/);
    });
});
