/**
 * anchored.ts — content the chain anchors, verified before it is used.
 *
 * Five kinds of document live off chain and are anchored on it by a digest:
 * a clause spec (its clause key, the digest of the spec without `block`), a
 * registered agreement (the list of keys' `agreementHash`), a
 * process design (the list of keys' `processDesignHash`), an agreement (the commitment's
 * `checkoutHash`) and attestation content (the `contentRef` an
 * `Attestation` event carries). A gateway can serve any bytes, so a reader
 * recomputes the digest before reading the document.
 *
 * `Anchored<T>` is the type of a document whose digest has been recomputed
 * and matched. The functions below are the only way to make one: each takes
 * what was fetched and the digest the chain holds, and returns the document
 * as `Anchored<T>` when they agree, `null` when they do not. A consumer that
 * must only ever read registry content takes `Anchored<T>`, so a path that
 * fetches and forgets the check does not compile. `Anchored<T>` is a `T`
 * wherever a `T` is taken, so a draft the designer is still composing and a
 * document read from the network flow through the same code.
 *
 * The digest proves the registrant published these bytes; the registries are
 * permissionless, so it says nothing about whether the bytes are hostile.
 * Parse untrusted text with `strippingReviver` before passing it here.
 */

import { keccak256, type Hex } from "viem";
import { computeClauseKey } from "./discovery.js";
import { computeCheckoutHash, type Agreement } from "./agreement.js";
import { strippingReviver } from "./safeJson.js";
import {
    agreementHashOf,
    assertClauseKeysAtOneLevel,
    assertNotReservedKey,
    processDesignHashOf,
    type ProcessDesign,
    type RegisteredAgreement,
    type HydratedProcessDesign,
} from "./process.js";
import { hexEqual, isPlainRecord, isBytes32Hex } from "./types.js";

declare const ANCHORED: unique symbol;

/** A document whose digest was recomputed and matched the chain's. Made only
 *  by the `anchor*` functions here, or derived from one by `deriveAnchored`.
 *
 *  It vouches for what the digest covers, and no more. `Anchored<RegisteredAgreement>`
 *  and `Anchored<ProcessDesign>` cover their composition, never the
 *  editorial prose beside it. `Anchored<Agreement>`
 *  covers the `clauses` and the `provenance`: `computeCheckoutHash` is the
 *  merkle root over the clause leaves and the reserved provenance leaf, so
 *  the top-level `buyer` and `seller` (and the format tag `version`) are NOT
 *  under the hash. Whoever served the document could
 *  have written any addresses there; a reader checks them against the
 *  commitment's own `buyer` and `seller` before relying on them. */
export type Anchored<T> = T & { readonly [ANCHORED]: true };

/** A clause spec, verified against its clause key: the fetched bytes are
 *  parsed (prototype-pollution keys stripped), and `computeClauseKey` of the
 *  parsed document — `keccak256` of the canonical bytes of the spec without
 *  its top-level `block` — equals the key. The byte form pinned does not
 *  matter, and neither does the `block`, which the key does not cover. A
 *  reader of the `block` takes `anchorClauseSpecAtUri`, which checks the CID
 *  too. Bytes that are not UTF-8 JSON are not a spec. */
export function anchorClauseSpec(fetched: Uint8Array | string, clauseKey: Hex | string): Anchored<unknown> | null {
    const doc = parseJsonDocument(fetched);
    if (doc === undefined) return null;
    return hexEqual(computeClauseKey(doc), clauseKey) ? (doc as Anchored<unknown>) : null;
}

/** A registered agreement's pinned document, verified against its
 *  the agreement key in the list of keys: `agreementHashOf` of the parsed document (the root
 *  over its composed clauses — the editorial fields are outside the key) equals
 *  the key, exactly as `anchorProcessDesign` recomputes the process design hash.
 *  Takes the fetched bytes or text (parsed with prototype-pollution keys
 *  stripped) or an already-parsed value. A failed parse, a document with no
 *  `clauses` object, a reserved key or a mismatch returns null — ABSENCE:
 *  the agreement, and so the process design, is not offered, and nothing falls
 *  back to another copy. */
export function anchorRegisteredAgreement(
    raw: Uint8Array | string | unknown,
    agreementHash: Hex | string,
): Anchored<RegisteredAgreement> | null {
    let doc: unknown = raw;
    if (typeof raw === "string" || raw instanceof Uint8Array) doc = parseJsonDocument(raw);
    if (!isPlainRecord(doc)) return null;
    const clauses = (doc as { clauses?: unknown }).clauses;
    if (!isPlainRecord(clauses)) return null;
    if (!isBytes32Hex(agreementHash)) return null;
    try {
        assertNotReservedKey(agreementHash);
    } catch {
        return null;
    }
    let recomputed: Hex;
    try {
        recomputed = agreementHashOf(doc as unknown as RegisteredAgreement);
    } catch {
        return null;
    }
    return hexEqual(recomputed, agreementHash) ? (doc as unknown as Anchored<RegisteredAgreement>) : null;
}

/** Fetched bytes (which must be UTF-8) or text, parsed as JSON with
 *  prototype-pollution keys stripped; `undefined` when they are not that. */
function parseJsonDocument(raw: Uint8Array | string): unknown {
    try {
        const text = typeof raw === "string" ? raw : new TextDecoder("utf-8", { fatal: true }).decode(raw);
        return JSON.parse(text, strippingReviver);
    } catch {
        return undefined;
    }
}

/**
 * Hydrate an anchored process design: read each DISTINCT agreement's registered
 * agreement through the caller's `readAgreement` (the SDK does no I/O — the
 * caller resolves the key to the registry binding's `contentURI`, whatever
 * its stake, and fetches it; null when it cannot) and verify every document
 * against its key (`anchorRegisteredAgreement`). Any agreement whose agreement
 * is unread or does not verify makes the whole process design ABSENT (null): a
 * process design is offered only when every agreement can be read.
 *
 * Throws when the design is read whole and is refused: a clause key of its
 * `processDesignClauses` also stands in an agreement it binds
 * (`assertClauseKeysAtOneLevel`), or an entry fills a clause its registered
 * agreement does not compose (`agreementClauses`). Every reader of a design
 * takes what this returns, so none reads such a design.
 */
export async function hydrateProcessDesign(
    processDesign: Anchored<ProcessDesign> | ProcessDesign,
    readAgreement: (agreementHash: Hex) => Promise<Uint8Array | string | unknown | null>,
): Promise<HydratedProcessDesign | null> {
    const agreements: Record<Hex, RegisteredAgreement> = {};
    for (const entry of processDesign.agreements) {
        const key = entry.agreementHash.toLowerCase() as Hex;
        if (agreements[key]) continue;
        let raw: unknown;
        try {
            raw = await readAgreement(entry.agreementHash);
        } catch {
            return null;
        }
        if (raw === null || raw === undefined) return null;
        const composed = anchorRegisteredAgreement(raw, entry.agreementHash);
        if (composed === null) return null;
        agreements[key] = composed;
    }
    const hydrated: HydratedProcessDesign = { processDesign, agreements };
    assertClauseKeysAtOneLevel(hydrated);
    return hydrated;
}

/** A process design, verified against the list of keys under the process design kind's
 *  `processDesignHash`: the merkle root over its agreement leaves and its
 *  process design clauses leaf is the hash. A document with no `agreements` array
 *  carries no composition and is not a process design; an agreement whose key is
 *  malformed or reserved does not hash. */
export function anchorProcessDesign(raw: unknown, processDesignHash: Hex | string): Anchored<ProcessDesign> | null {
    if (raw === null || typeof raw !== "object" || !Array.isArray((raw as { agreements?: unknown }).agreements)) return null;
    let recomputed: Hex;
    try {
        recomputed = processDesignHashOf(raw as ProcessDesign);
    } catch {
        return null;
    }
    return hexEqual(recomputed, processDesignHash) ? (raw as Anchored<ProcessDesign>) : null;
}

/** An agreement, verified against the commitment's `checkoutHash`: the
 *  merkle root over its clause leaves, its provenance leaf and its topology
 *  leaf is the hash. A document whose leaves do not hash (malformed,
 *  duplicated clause keys, a clause entry under a reserved key
 *  (`PROVENANCE_LEAF_KEY`, `TOPOLOGY_LEAF_DOMAIN`), a withheld `dataHash`
 *  that is not 32 bytes, a `provenance` that is not two 32-byte hex keys,
 *  a `follows` that is not a list of distinct 32-byte order hashes) is not
 *  the agreement. The
 *  top-level `buyer` and `seller` are outside the hash and pass unchecked
 *  here — check them against the commitment. */
export function anchorAgreement(raw: unknown, checkoutHash: Hex | string): Anchored<Agreement> | null {
    if (raw === null || typeof raw !== "object" || !Array.isArray((raw as { clauses?: unknown }).clauses)) return null;
    const provenance = (raw as { provenance?: unknown }).provenance;
    if (provenance !== undefined) {
        if (!isPlainRecord(provenance)) return null;
        const { agreementHash, processDesignHash } = provenance as { agreementHash?: unknown; processDesignHash?: unknown };
        if (!isBytes32Hex(agreementHash) || !isBytes32Hex(processDesignHash)) return null;
    }
    let recomputed: Hex;
    try {
        recomputed = computeCheckoutHash(raw as Agreement);
    } catch {
        return null;
    }
    return hexEqual(recomputed, checkoutHash) ? (raw as Anchored<Agreement>) : null;
}

/** Attestation content, verified against the `contentRef` its event carries:
 *  the bytes hash to it under keccak256. */
export function anchorAttestationContent(content: Hex, contentRef: Hex | string): Anchored<Hex> | null {
    return hexEqual(keccak256(content), contentRef) ? (content as Anchored<Hex>) : null;
}

/** What is read out of an anchored document is anchored too: `derive` runs
 *  on the verified document and its result carries the same type. A parse
 *  that rejects the document throws, and the throw propagates. */
export function deriveAnchored<T, U>(source: Anchored<T>, derive: (document: T) => U): Anchored<U> {
    return derive(source) as Anchored<U>;
}
