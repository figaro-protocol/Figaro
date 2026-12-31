/**
 * clauseSpecAtUri.ts — a clause spec read at its registered URI, held to the
 * bytes the registrant pinned, `block` included.
 *
 * The clause key leaves the spec's top-level `block` out, so the key check
 * alone (`anchorClauseSpec`) accepts the registered spec served with another
 * `block`. The SDK's sign gate reads that `block`: the designer's fills it
 * holds unchanged (`block.design.fills`), and the article, scope and fills
 * that name the field pinning the token (`specDenominationPinField`). The CID
 * in the registered `contentURI` covers every byte, so a reader checks it as
 * well (`docs/DESIGN_DECISIONS.md` § 40).
 */

import type { Hex } from "viem";
import { anchorClauseSpec, type Anchored } from "./anchored.js";
import { checkContentAddress } from "./contentAddress.js";
import { parseClauseSpec } from "./clauses/index.js";
import { readProjectionHints, type ProjectionSpecView } from "./projection.js";

/** A clause spec read at the `contentURI` its registry binding names,
 *  verified twice: the fetched bytes hash to the CID that URI names
 *  (`checkContentAddress`), and the parsed spec hashes to the clause key
 *  (`anchorClauseSpec`). Text is taken as its UTF-8 bytes. Null when either
 *  check fails, and for a URI that names no CID or one in a form
 *  `checkContentAddress` cannot recompute: the spec is not read. */
export function anchorClauseSpecAtUri(
    fetched: Uint8Array | string,
    contentURI: string,
    clauseKey: Hex | string,
): Anchored<unknown> | null {
    const bytes = typeof fetched === "string" ? new TextEncoder().encode(fetched) : fetched;
    if (checkContentAddress(contentURI, bytes) !== "match") return null;
    return anchorClauseSpec(bytes, clauseKey);
}

/** The view a `SpecSource` serves for one clause, made from a spec document
 *  the caller read and trusts under `clauseKey`: this checks neither the key
 *  nor the URI (`clauseSpecViewAtUri` does). The spec is parsed by
 *  `parseClauseSpec`, with the hints of its `block` (`readProjectionHints`).
 *  Null when the document is not a clause spec, or its `block` is malformed:
 *  a spec is served with every hint its `block` declares or not at all, so a
 *  `block` the reader could not read never switches off a check that reads it. */
export function clauseSpecView(raw: unknown, clauseKey: Hex): ProjectionSpecView | null {
    const parsed = parseClauseSpec(raw);
    if (!parsed.ok) return null;
    const read = readProjectionHints(raw);
    return read.ok ? { ...parsed.spec, clauseKey, hints: read.hints } : null;
}

/** The view (`clauseSpecView`) of the bytes read at a clause's registered
 *  `contentURI`, anchored by `anchorClauseSpecAtUri`. Null when the bytes fail
 *  either of its checks, and where `clauseSpecView` answers null. */
export function clauseSpecViewAtUri(
    fetched: Uint8Array | string,
    contentURI: string,
    clauseKey: Hex,
): ProjectionSpecView | null {
    const anchored = anchorClauseSpecAtUri(fetched, contentURI, clauseKey);
    return anchored === null ? null : clauseSpecView(anchored, clauseKey);
}
