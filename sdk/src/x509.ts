/**
 * A minimal reader of X.509 certificates in DER, and the validation of an
 * `x5c` certificate chain up to a trust anchor the caller supplies. It serves
 * the Inline X.509 Certificates mechanism of SD-JWT VC
 * (draft-ietf-oauth-sd-jwt-vc-28, § 2.5), read with RFC 7515 § 4.1.6 (the
 * `x5c` header parameter) and RFC 5280 (the certificate profile and § 6.1,
 * the path validation it names).
 *
 * The SDK bundles no trust anchor. A chain is valid only up to an anchor the
 * caller passed; with none, or with a chain that reaches none, the outcome is
 * unchecked, never a pass.
 *
 * What is checked, for each certificate of the path from the end-entity
 * certificate up to the anchor:
 *   - the DER structure of RFC 5280 § 4.1, with the inner and outer signature
 *     algorithms identical (§ 4.1.1.2) and no extension twice (§ 4.2);
 *   - the signature over the TBSCertificate, under the key of the
 *     certificate that follows it in `x5c` (RFC 7515 § 4.1.6: each one
 *     directly certifies the one before), or of the anchor;
 *   - the issuer name equal, octet for octet, to the subject name of the
 *     certificate or anchor that signs it (RFC 5280 § 6.1.3 (a)(4)), which
 *     is stricter than the name comparison of § 7.1;
 *   - the validity period at the check's time, both ends inclusive
 *     (§ 4.1.2.5, § 6.1.3 (a)(2));
 *   - for each certificate that signs another of the path, a
 *     basicConstraints extension with `cA` true (§ 4.2.1.9, § 6.1.4 (k)),
 *     and a `pathLenConstraint`, when present, no smaller than the number of
 *     intermediate certificates below it (§ 6.1.4 (l), (m)), counting
 *     self-issued ones too, which is stricter than § 6.1.4 (l).
 *
 * What is NOT checked, so no outcome claims it:
 *   - revocation of any certificate (no CRL and no OCSP is read);
 *   - name constraints (§ 4.2.1.10), certificate policies and policy
 *     constraints (§ 4.2.1.4, § 4.2.1.11, § 6.1.3 (d) to (f)), and key usage
 *     and extended key usage (§ 4.2.1.3, § 4.2.1.12);
 *   - any other extension, critical or not: an unrecognized critical
 *     extension does not refuse the certificate here, unlike § 4.2;
 *   - the trust anchor itself: it is taken as given, by its subject name and
 *     key (§ 6.1.1 (d)), with no validity period and no extension read.
 *
 * Signature algorithms checked: ecdsa-with-SHA256, -SHA384 and -SHA512 over
 * P-256, P-384 and P-521 (RFC 5758 § 3.2, RFC 5480), and Ed25519 (RFC 8410).
 * Any other, RSA among them, gives unchecked.
 */

import { p256, p384, p521 } from "@noble/curves/nist";
import { ed25519 } from "@noble/curves/ed25519";
import { sha256, sha384, sha512 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { b64UrlDecode, b64UrlEncode } from "./handoff/ecdh.js";

/** A chain this reader cannot decide: the caller reports unchecked. */
export class X509Unchecked extends Error {}

interface Tlv {
    tag: number;
    /** The whole element, its tag and length included. */
    raw: Uint8Array;
    content: Uint8Array;
}

/** One DER element at `at`: a single-octet tag and a definite length in its
 *  minimal form (X.690 § 10.1); throws on anything else. */
function readTlv(buf: Uint8Array, at: number): { tlv: Tlv; next: number } {
    if (at + 2 > buf.length) throw new Error("the certificate's DER ends early");
    const tag = buf[at]!;
    if ((tag & 0x1f) === 0x1f) throw new Error("the certificate's DER uses a multi-octet tag");
    let len = buf[at + 1]!;
    let head = 2;
    if (len & 0x80) {
        const n = len & 0x7f;
        if (n === 0 || n > 4 || at + 2 + n > buf.length) throw new Error("the certificate's DER carries a length it does not allow");
        len = 0;
        for (let i = 0; i < n; i++) len = len * 256 + buf[at + 2 + i]!;
        if (buf[at + 2] === 0 || len < 0x80) throw new Error("the certificate's DER carries a length not in its minimal form");
        head += n;
    }
    const end = at + head + len;
    if (end > buf.length) throw new Error("the certificate's DER ends early");
    return { tlv: { tag, raw: buf.subarray(at, end), content: buf.subarray(at + head, end) }, next: end };
}

/** The elements inside a constructed element's content. */
function children(content: Uint8Array): Tlv[] {
    const out: Tlv[] = [];
    for (let at = 0; at < content.length;) {
        const { tlv, next } = readTlv(content, at);
        out.push(tlv);
        at = next;
    }
    return out;
}

function expect(t: Tlv | undefined, tag: number, what: string): Tlv {
    if (!t || t.tag !== tag) throw new Error(`the certificate's ${what} is missing or malformed`);
    return t;
}

const SEQUENCE = 0x30, INTEGER = 0x02, BIT_STRING = 0x03, OCTET_STRING = 0x04, OID = 0x06, BOOLEAN = 0x01;
const UTC_TIME = 0x17, GENERALIZED_TIME = 0x18;

// Object identifiers, as the hex of their DER content.
const OID_ECDSA_SHA256 = "2a8648ce3d040302";
const OID_ECDSA_SHA384 = "2a8648ce3d040303";
const OID_ECDSA_SHA512 = "2a8648ce3d040304";
const OID_ED25519 = "2b6570";
const OID_EC_PUBLIC_KEY = "2a8648ce3d0201";
const OID_P256 = "2a8648ce3d030107";
const OID_P384 = "2b81040022";
const OID_P521 = "2b81040023";
const OID_BASIC_CONSTRAINTS = "551d13";
const OID_SUBJECT_ALT_NAME = "551d11";

/** A certificate's public key, as this reader can use it. */
export type CertificateKey =
    | { kind: "ec"; curve: "P-256" | "P-384" | "P-521"; point: Uint8Array }
    | { kind: "ed25519"; key: Uint8Array }
    | { kind: "other" };

/** The parts of a certificate this reader uses. */
export interface Certificate {
    der: Uint8Array;
    tbs: Uint8Array;
    /** The signature algorithm's DER, parameters included. */
    signatureAlgorithm: Uint8Array;
    signature: Uint8Array;
    issuer: Uint8Array;
    subject: Uint8Array;
    notBefore: number;
    notAfter: number;
    key: CertificateKey;
    /** basicConstraints, when the certificate carries the extension. */
    basicConstraints?: { cA: boolean; pathLen?: number };
    /** The dNSName and uniformResourceIdentifier entries of subjectAltName. */
    dnsNames: string[];
    uris: string[];
}

/** RFC 5280 § 4.1.2.5.1 and § 4.1.2.5.2: seconds since the epoch. */
function readTime(t: Tlv): number {
    const text = new TextDecoder().decode(t.content);
    const m = t.tag === UTC_TIME ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text)
        : t.tag === GENERALIZED_TIME ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text) : null;
    if (!m) throw new Error("the certificate's validity is not a UTCTime or GeneralizedTime in UTC");
    let year = Number(m[1]);
    if (t.tag === UTC_TIME) year += year >= 50 ? 1900 : 2000;
    const [mo, d, h, mi, s] = [m[2], m[3], m[4], m[5], m[6]].map(Number) as [number, number, number, number, number];
    const ms = Date.UTC(year, mo - 1, d, h, mi, s);
    const back = new Date(ms);
    if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) {
        throw new Error("the certificate's validity names a time that does not exist");
    }
    return ms / 1000;
}

function readKey(spki: Tlv): CertificateKey {
    const [alg, bits] = children(spki.content);
    const algParts = children(expect(alg, SEQUENCE, "subjectPublicKeyInfo").content);
    const bitString = expect(bits, BIT_STRING, "subjectPublicKey");
    if (bitString.content[0] !== 0) return { kind: "other" };
    const keyBytes = bitString.content.subarray(1);
    const algOid = bytesToHex(expect(algParts[0], OID, "key algorithm").content);
    if (algOid === OID_ED25519 && algParts.length === 1 && keyBytes.length === 32) return { kind: "ed25519", key: keyBytes };
    if (algOid === OID_EC_PUBLIC_KEY && algParts[1]?.tag === OID) {
        const curveOid = bytesToHex(algParts[1].content);
        const curve = curveOid === OID_P256 ? "P-256" : curveOid === OID_P384 ? "P-384" : curveOid === OID_P521 ? "P-521" : undefined;
        if (curve) return { kind: "ec", curve, point: keyBytes };
    }
    return { kind: "other" };
}

/** Read one DER certificate (RFC 5280 § 4.1). Throws when it is malformed. */
export function readCertificate(der: Uint8Array): Certificate {
    const { tlv: cert, next } = readTlv(der, 0);
    if (next !== der.length) throw new Error("the certificate carries bytes after its DER");
    const [tbsT, algT, sigT, ...rest] = children(expect(cert, SEQUENCE, "structure").content);
    if (rest.length !== 0) throw new Error("the certificate carries more than three parts");
    const tbs = expect(tbsT, SEQUENCE, "TBSCertificate");
    const sigAlg = expect(algT, SEQUENCE, "signatureAlgorithm");
    const sig = expect(sigT, BIT_STRING, "signatureValue");
    if (sig.content[0] !== 0) throw new Error("the certificate's signature has unused bits");

    const parts = children(tbs.content);
    let i = 0;
    if (parts[i]?.tag === 0xa0) i++; // version
    expect(parts[i++], INTEGER, "serialNumber");
    const innerAlg = expect(parts[i++], SEQUENCE, "signature");
    if (bytesToHex(innerAlg.raw) !== bytesToHex(sigAlg.raw)) throw new Error("the certificate's two signature algorithms differ");
    const issuer = expect(parts[i++], SEQUENCE, "issuer");
    const validity = children(expect(parts[i++], SEQUENCE, "validity").content);
    if (validity.length !== 2) throw new Error("the certificate's validity is malformed");
    const subject = expect(parts[i++], SEQUENCE, "subject");
    const key = readKey(expect(parts[i++], SEQUENCE, "subjectPublicKeyInfo"));
    if (parts[i]?.tag === 0x81) i++; // issuerUniqueID
    if (parts[i]?.tag === 0x82) i++; // subjectUniqueID

    const out: Certificate = {
        der, tbs: tbs.raw, signatureAlgorithm: sigAlg.raw, signature: sig.content.subarray(1),
        issuer: issuer.raw, subject: subject.raw,
        notBefore: readTime(validity[0]!), notAfter: readTime(validity[1]!),
        key, dnsNames: [], uris: [],
    };
    if (parts[i]?.tag === 0xa3) {
        const seen = new Set<string>();
        const [list] = children(parts[i]!.content);
        for (const ext of children(expect(list, SEQUENCE, "extensions").content)) {
            const fields = children(expect(ext, SEQUENCE, "extension").content);
            const oid = bytesToHex(expect(fields[0], OID, "extension's id").content);
            if (seen.has(oid)) throw new Error("the certificate carries one extension twice");
            seen.add(oid);
            const value = expect(fields[fields[1]?.tag === BOOLEAN ? 2 : 1], OCTET_STRING, "extension's value").content;
            if (oid === OID_BASIC_CONSTRAINTS) {
                const bc = children(expect(readTlv(value, 0).tlv, SEQUENCE, "basicConstraints").content);
                let j = 0;
                const cA = bc[j]?.tag === BOOLEAN ? bc[j++]!.content[0] === 0xff : false;
                const pl = bc[j]?.tag === INTEGER ? bc[j]!.content : undefined;
                if (pl && (pl.length > 4 || (pl[0]! & 0x80) !== 0)) throw new Error("the certificate's pathLenConstraint is malformed");
                out.basicConstraints = { cA, ...(pl && { pathLen: pl.reduce((a, b) => a * 256 + b, 0) }) };
            } else if (oid === OID_SUBJECT_ALT_NAME) {
                for (const name of children(expect(readTlv(value, 0).tlv, SEQUENCE, "subjectAltName").content)) {
                    // GeneralName [2] dNSName and [6] uniformResourceIdentifier, both IA5String.
                    if (name.tag === 0x82) out.dnsNames.push(new TextDecoder().decode(name.content));
                    if (name.tag === 0x86) out.uris.push(new TextDecoder().decode(name.content));
                }
            }
        }
        i++;
    }
    if (i !== parts.length) throw new Error("the certificate's TBSCertificate carries parts this reader does not know");
    return out;
}

/** Whether `signer`'s key carries a signature over `cert`'s TBSCertificate.
 *  Throws `X509Unchecked` for an algorithm or a key this reader does not
 *  check. */
function signedBy(cert: Certificate, signer: CertificateKey): boolean {
    const alg = children(readTlv(cert.signatureAlgorithm, 0).tlv.content);
    const oid = bytesToHex(expect(alg[0], OID, "signature algorithm").content);
    if (oid === OID_ED25519) {
        if (signer.kind !== "ed25519") return false;
        try {
            return ed25519.verify(cert.signature, cert.tbs, signer.key);
        } catch {
            return false;
        }
    }
    const hash = oid === OID_ECDSA_SHA256 ? sha256 : oid === OID_ECDSA_SHA384 ? sha384 : oid === OID_ECDSA_SHA512 ? sha512 : undefined;
    if (!hash || alg.length !== 1) throw new X509Unchecked("a certificate of the chain is signed with an algorithm this verifier does not check");
    if (signer.kind === "other") throw new X509Unchecked("a certificate of the chain is signed under a key this verifier does not read");
    if (signer.kind !== "ec") return false;
    const curve = signer.curve === "P-256" ? p256 : signer.curve === "P-384" ? p384 : p521;
    try {
        return curve.verify(cert.signature, hash(cert.tbs), signer.point, { prehash: false, lowS: false, format: "der" });
    } catch {
        return false;
    }
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, k) => v === b[k]);

/** The DER of each `x5c` entry: standard base64, not base64url, in its
 *  canonical padded form (RFC 7515 § 4.1.6). Throws when malformed. */
export function x5cCertificates(x5c: unknown): Certificate[] {
    if (!Array.isArray(x5c) || x5c.length === 0) throw new Error("the x5c header is not a non-empty array");
    return x5c.map((entry) => {
        if (typeof entry !== "string" || entry.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(entry)) {
            throw new Error("an x5c entry is not base64");
        }
        const url = entry.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        const der = b64UrlDecode(url);
        if (b64UrlEncode(der) !== url) throw new Error("an x5c entry is not canonical base64");
        return readCertificate(der);
    });
}

/**
 * Validate the path from `chain[0]`, the end-entity certificate, to one of
 * `anchors`, at `now` (seconds since the epoch). The path ends at the first
 * certificate of `chain` identical to an anchor, or, when none is, at an
 * anchor whose subject name is the last certificate's issuer name.
 *
 * Throws an `Error` when a certificate of the path is malformed, outside its
 * validity, signed by a key that does not verify it, or signs another while
 * no CA; throws `X509Unchecked` when no anchor was supplied, no time of check
 * was given, the chain reaches no anchor, or an algorithm or key is one this
 * reader does not check. See the module comment for what is not checked.
 */
export function validateCertificatePath(chain: readonly Certificate[], anchors: readonly Certificate[], now: number | undefined): void {
    const k = chain.findIndex((c) => anchors.some((a) => sameBytes(a.der, c.der)));
    const path = k === -1 ? chain : chain.slice(0, k);
    for (let j = 0; j + 1 < path.length; j++) {
        const [cert, signer] = [path[j]!, path[j + 1]!];
        if (!sameBytes(cert.issuer, signer.subject)) throw new Error("a certificate of the x5c chain is not certified by the one that follows it");
        if (!signer.basicConstraints?.cA) throw new Error("a certificate of the x5c chain signs another and is no CA");
        if (signer.basicConstraints.pathLen !== undefined && signer.basicConstraints.pathLen < j) {
            throw new Error("a certificate of the x5c chain stands above more intermediate certificates than its pathLenConstraint allows");
        }
        if (!signedBy(cert, signer.key)) throw new Error("a certificate's signature in the x5c chain does not verify");
    }
    if (anchors.length === 0) throw new X509Unchecked("the issuer JWT's key is in an x5c chain, and this reader supplied no X.509 trust anchor");
    if (now === undefined) throw new X509Unchecked("the issuer JWT's key is in an x5c chain, and no time of check was given for its validity");
    for (const cert of path) {
        if (now < cert.notBefore || now > cert.notAfter) throw new Error("a certificate of the x5c chain is outside its validity at the time of the check");
    }
    if (k !== -1) {
        // The path ends below an anchor carried in x5c: that anchor signs the last certificate of the path.
        if (path.length === 0) return;
        const last = path[path.length - 1]!, anchor = chain[k]!;
        if (!sameBytes(last.issuer, anchor.subject) || !signedBy(last, anchor.key)) {
            throw new Error("the certificate below the trust anchor in the x5c chain is not signed by it");
        }
        return;
    }
    const last = chain[chain.length - 1]!;
    const named = anchors.filter((a) => sameBytes(a.subject, last.issuer));
    if (named.length === 0) throw new X509Unchecked("the x5c chain reaches none of the trust anchors this reader supplied");
    if (!named.some((a) => signedBy(last, a.key))) throw new Error("the last certificate of the x5c chain is not signed by the trust anchor it names");
}

/** Whether the end-entity certificate binds `iss` through its
 *  subjectAltName (RFC 5280 § 4.2.1.6), as SD-JWT VC § 2.5 allows: a
 *  uniformResourceIdentifier equal to `iss`, or a dNSName equal, case
 *  ignored, to the host of an `iss` of the form `https://<host>`. A wildcard
 *  dNSName binds nothing. */
export function certificateBindsIssuer(cert: Certificate, iss: string): boolean {
    if (cert.uris.includes(iss)) return true;
    const m = /^https:\/\/([A-Za-z0-9.-]+)$/.exec(iss);
    return m !== null && cert.dnsNames.some((d) => !d.includes("*") && d.toLowerCase() === m[1]!.toLowerCase());
}

/** The end-entity certificate's key as a JWK the JWS check reads, or
 *  `undefined` when it is neither a P-256 nor an Ed25519 key. */
export function certificateJwk(cert: Certificate): Record<string, unknown> | undefined {
    if (cert.key.kind === "ed25519") return { kty: "OKP", crv: "Ed25519", x: b64UrlEncode(cert.key.key) };
    if (cert.key.kind === "ec" && cert.key.curve === "P-256") {
        let raw: Uint8Array;
        try {
            raw = p256.ProjectivePoint.fromHex(cert.key.point).toRawBytes(false);
        } catch {
            return undefined;
        }
        return { kty: "EC", crv: "P-256", x: b64UrlEncode(raw.slice(1, 33)), y: b64UrlEncode(raw.slice(33)) };
    }
    return undefined;
}

/** Whether two certificates are the same DER. */
export const sameCertificate = (a: Certificate, b: Certificate): boolean => sameBytes(a.der, b.der);
