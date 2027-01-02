/**
 * anchoredContent — registry-anchored documents, verified before use.
 *
 * A clause spec, a registered agreement and a process design are fetched
 * from IPFS through whatever gateway the host configured, and the registries
 * anchor each one on chain: the clause key in the list of keyss a clause by the hash of its
 * canonical spec without `block` (the clause key), the agreement key in the list of keyss a registered
 * agreement by `agreementHashOf` of its document, the process design key in the list of keyss the
 * process design by its process design hash. A gateway can serve any bytes, so the
 * bytes are checked against the anchor before anything reads them, by the
 * SDK's `anchorClauseSpec`, `anchorRegisteredAgreement` and `anchorProcessDesign` —
 * the functions the frontend verifies with. A
 * document that does not hash to its anchor reads as absence, never as the
 * registry's content: the verification is what makes an untrusted gateway an
 * acceptable transport (`witnessContent.mjs` holds attestation content to the
 * same rule).
 *
 * The parse strips `__proto__`, `constructor` and `prototype` keys: the
 * anchor proves the registrant published these bytes, and the registries are
 * permissionless, so it says nothing about whether the bytes are hostile.
 */

import {
    agreementHashOf,
    anchorClauseSpec,
    anchorRegisteredAgreement,
    anchorProcessDesign,
    strippingReviver,
    processDesignHashOf,
} from "@figaro-protocol/sdk";
import { fetchUriBytes, fetchUriText } from "./ipfsRead.mjs";

/** Parse untrusted JSON text; `null` when it is not JSON. */
function parseUntrusted(text) {
    try {
        return JSON.parse(text, strippingReviver);
    } catch {
        return null;
    }
}

/**
 * A live clause's spec, verified against its clause key: the fetched bytes
 * are parsed, and `computeClauseKey` of the spec — keccak256 of its canonical
 * bytes without the top-level `block` — must equal the key
 * (`anchorClauseSpec`). The byte form and the `block` are outside the key.
 *
 * @param clause  a `RegisteredClause` from the discovery graph
 *                (`contentURI`, `clauseKey`)
 * @returns `{ raw, text }` (the parsed spec and its text), or `{ absent }`
 *          naming why: not served, or not the spec the key names.
 *          Throws only when every gateway failed to answer.
 */
export async function fetchAnchoredClauseSpec(clause, options = {}) {
    const bytes = await fetchUriBytes(clause.contentURI, options);
    if (bytes === null) return { absent: "not served" };
    const raw = anchorClauseSpec(bytes, clause.clauseKey);
    if (raw === null) return { absent: `the document served is not the spec the clause key ${clause.clauseKey} names` };
    return { raw, text: new TextDecoder().decode(bytes) };
}

/**
 * A document the registry keys by its parsed form: fetched, parsed as
 * untrusted JSON, checked for its shape and then against its anchor.
 *
 * `accepts` says whether the parsed value has the document's shape, `anchor`
 * is the SDK's check (`null` when the key differs), and `recompute` names the
 * key the served document does give, for the reason of the absence, in the
 * words `verb` and `noKey`.
 *
 * @returns `{ value, text }` (what `anchor` returned), or `{ absent }`.
 */
async function fetchAnchored({ uri, key, notA, accepts, anchor, recompute, verb, noKey }, options) {
    const text = await fetchUriText(uri, options);
    if (text === null) return { absent: "not served" };
    const parsed = parseUntrusted(text);
    if (parsed === null || typeof parsed !== "object" || !accepts(parsed)) return { absent: notA };
    const value = anchor(parsed, key);
    if (value !== null) return { value, text };
    let recomputed;
    try {
        recomputed = recompute(parsed);
    } catch {
        recomputed = noKey;
    }
    return { absent: `${verb} ${recomputed}, the registry anchors ${key}` };
}

/**
 * A registered agreement's document, verified against its agreement hash:
 * `agreementHashOf` of the parsed document (the root over its composed
 * clauses — the editorial fields are outside the key) must equal the key. Read from the
 * binding whatever its stake: a binding is never cleared, so a process design
 * composed from a withdrawn agreement still hydrates.
 *
 * @param agreement  a `AgreementBinding` from the discovery graph
 *                   (`contentURI`, `agreementHash`)
 * @returns `{ composed, text }`, or `{ absent }` naming why. Throws only when
 *          every gateway failed to answer.
 */
export async function fetchAnchoredRegisteredAgreement(agreement, options = {}) {
    const { value: composed, text, absent } = await fetchAnchored({
        uri: agreement.contentURI,
        key: agreement.agreementHash,
        notA: "not a registered agreement",
        accepts: (parsed) => parsed.clauses !== null && typeof parsed.clauses === "object",
        anchor: anchorRegisteredAgreement,
        recompute: agreementHashOf,
        verb: "keys to",
        noKey: "no key",
    }, options);
    return absent ? { absent } : { composed, text };
}

/**
 * A live process design's pinned document, verified against its process design hash.
 *
 * @param registered  a `RegisteredProcessDesign` from the discovery graph
 *                  (`contentURI`, `processDesignHash`)
 * @returns `{ processDesign, text }`, or `{ absent }` naming why. Throws only when
 *          every gateway failed to answer.
 */
export async function fetchAnchoredProcessDesign(registered, options = {}) {
    const { value: processDesign, text, absent } = await fetchAnchored({
        uri: registered.contentURI,
        key: registered.processDesignHash,
        notA: "not a process design",
        accepts: (parsed) => Array.isArray(parsed.agreements),
        anchor: anchorProcessDesign,
        recompute: processDesignHashOf,
        verb: "hashes to",
        noKey: "no root",
    }, options);
    return absent ? { absent } : { processDesign, text };
}
