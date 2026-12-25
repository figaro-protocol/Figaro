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
    const text = await fetchUriText(agreement.contentURI, options);
    if (text === null) return { absent: "not served" };
    const parsed = parseUntrusted(text);
    if (parsed === null || typeof parsed !== "object" || parsed.clauses === null || typeof parsed.clauses !== "object") {
        return { absent: "not a registered agreement" };
    }
    const composed = anchorRegisteredAgreement(parsed, agreement.agreementHash);
    if (composed === null) {
        let recomputed;
        try {
            recomputed = agreementHashOf(parsed);
        } catch {
            recomputed = "no key";
        }
        return { absent: `keys to ${recomputed}, the registry anchors ${agreement.agreementHash}` };
    }
    return { composed, text };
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
    const text = await fetchUriText(registered.contentURI, options);
    if (text === null) return { absent: "not served" };
    const processDesign = parseUntrusted(text);
    if (processDesign === null || typeof processDesign !== "object" || !Array.isArray(processDesign.agreements)) {
        return { absent: "not a process design" };
    }
    if (anchorProcessDesign(processDesign, registered.processDesignHash) === null) {
        let recomputed;
        try {
            recomputed = processDesignHashOf(processDesign);
        } catch {
            recomputed = "no root";
        }
        return { absent: `hashes to ${recomputed}, the registry anchors ${registered.processDesignHash}` };
    }
    return { processDesign, text };
}
