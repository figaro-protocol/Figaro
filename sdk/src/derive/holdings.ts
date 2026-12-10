/**
 * @figaro-protocol/sdk/derive — Checking a wallet's own holdings
 *
 * A party keeps the private half of its trades itself: the reports it filed
 * or received, the private clauses it committed, and the raw device captures
 * behind the public artifacts it pinned. `checkHoldings` checks a copy of
 * those holdings, from any tool, against the public data a reader holds,
 * so a stranger's tool can tell which items are the ones the chain fixed.
 *
 * Each item is checked twice: against its own fingerprint, and against the
 * place the public data gives it.
 * - A report's bytes hash to its `contentRef` (`anchorAttestationContent`),
 *   and an `Attestation` event at its order, clause and stage carries that
 *   `contentRef`.
 * - A committed clause hashes to its data hash (`hashClauseData`), under its
 *   clause key, and the public form of the agreement, anchored to its
 *   `checkoutHash` (`anchorAgreement`), withholds that clause with that data
 *   hash.
 * - A raw capture hashes to the `rawCaptureHash` it names
 *   (`canonicalContentHash`) and carries a 32-byte blinding value.
 * An item that fails is listed in `unread` with its reason, and never kept.
 * A copy made for another wallet or another chain is refused whole.
 *
 * The check proves that an item is the one fingerprinted. It never proves
 * that the item is true.
 */

import type { Address, Hex } from "../types.js";
import { isBytes32Hex } from "../types.js";
import { canonicalContentHash, hashClauseData, type AgreementClause } from "../agreement.js";
import { anchorAgreement, anchorAttestationContent } from "../anchored.js";
import type { Unread } from "./scope.js";

/** Whose holdings these are: a wallet on a chain. */
export interface HoldingsOwner {
    chainId: number;
    address: Address;
}

/** Where a report sits on the chain: its order, its clause and its stage. */
export interface ReportPlace {
    orderHash: Hex;
    clauseId: Hex;
    stage: number;
}

/** What the reader holds of the public data, read from the chain and
 *  public storage. */
export interface HoldingsPublicRecord {
    /** The `contentRef` of every `Attestation` event at this place. */
    contentRefsAt(place: ReportPlace): readonly Hex[];
    /** The public form of the agreement committed under `checkoutHash`, as
     *  fetched; undefined where the reader did not fetch it. It is anchored
     *  here before it is used. */
    publicAgreementOf(checkoutHash: Hex): unknown;
}

/** A report that checks: its place, its fingerprint and its bytes. */
export interface CheckedReport extends ReportPlace {
    contentRef: Hex;
    content: Hex;
    /** True for a copy received from the counterparty. */
    received: boolean;
}

/** A committed private clause that checks: the agreement, the clause key,
 *  the data hash, and the clause entry with its values. */
export interface CheckedCommittedClause {
    checkoutHash: Hex;
    clauseKey: Hex;
    dataHash: Hex;
    clauseEntry: AgreementClause;
}

/** A raw device capture that checks against the hash it names. */
export interface CheckedCapture {
    uri: string;
    rawCaptureHash: Hex;
    raw: Record<string, unknown>;
}

/** The result: every item that checks, and every item that does not, with
 *  its reason. `refusal` is set, and nothing is read, for a copy whose owner
 *  is not `owner`. */
export interface HoldingsCheck {
    refusal: string | null;
    reports: CheckedReport[];
    committed: CheckedCommittedClause[];
    captures: CheckedCapture[];
    unread: Unread[];
}

function asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asList(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

function isStage(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

function checkReport(raw: unknown, record: HoldingsPublicRecord): CheckedReport | Unread {
    const e = asRecord(raw);
    const orderHash = isBytes32Hex(e.orderHash) ? e.orderHash : undefined;
    if (!orderHash || !isBytes32Hex(e.clauseId) || !isStage(e.stage) || !isBytes32Hex(e.contentRef)) {
        return { part: "a report", ...(orderHash ? { orderHash } : {}), reason: "its place or its fingerprint does not parse" };
    }
    const content = typeof e.content === "string" && /^0x([0-9a-fA-F]{2})*$/.test(e.content) ? (e.content as Hex) : null;
    if (!content || !anchorAttestationContent(content, e.contentRef)) {
        return { part: "a report", orderHash, reason: "its bytes do not hash to its fingerprint" };
    }
    const place = { orderHash, clauseId: e.clauseId, stage: e.stage };
    const ref = e.contentRef.toLowerCase();
    if (!record.contentRefsAt(place).some((r) => r.toLowerCase() === ref)) {
        return { part: "a report", orderHash, reason: "no attestation at its order, clause and stage carries its fingerprint" };
    }
    return { ...place, contentRef: e.contentRef, content, received: e.received === true };
}

function checkCommitted(raw: unknown, record: HoldingsPublicRecord): CheckedCommittedClause | Unread {
    const e = asRecord(raw);
    const part = "a committed private clause";
    if (!isBytes32Hex(e.checkoutHash) || !isBytes32Hex(e.clauseKey) || !isBytes32Hex(e.dataHash)) {
        return { part, reason: "its place does not parse" };
    }
    const { checkoutHash, clauseKey, dataHash } = e;
    const clauseEntry = asRecord(e.clauseEntry) as unknown as AgreementClause;
    let hash: Hex | null = null;
    try {
        if (clauseEntry.data !== undefined && clauseEntry.dataHash === undefined && typeof clauseEntry.clause === "string") {
            hash = hashClauseData(clauseEntry);
        }
    } catch {
        hash = null;
    }
    if (!hash || hash.toLowerCase() !== dataHash.toLowerCase() || clauseEntry.clause.toLowerCase() !== clauseKey.toLowerCase()) {
        return { part, reason: "its values do not hash to its data hash under its clause key" };
    }
    const fetched = record.publicAgreementOf(checkoutHash);
    const anchored = fetched === undefined ? null : anchorAgreement(fetched, checkoutHash);
    if (!anchored) {
        return { part, reason: "the public form of its agreement was not read, or does not hash to its checkoutHash" };
    }
    const withheld = anchored.clauses.some(
        (c) => c.clause.toLowerCase() === clauseKey.toLowerCase() && c.dataHash !== undefined && c.dataHash.toLowerCase() === dataHash.toLowerCase(),
    );
    if (!withheld) return { part, reason: "its agreement withholds no clause with this key and data hash" };
    return { checkoutHash, clauseKey, dataHash, clauseEntry };
}

function checkCapture(raw: unknown): CheckedCapture | Unread {
    const e = asRecord(raw);
    const part = "a raw device capture";
    const captured = asRecord(e.raw);
    if (typeof e.uri !== "string" || e.uri === "" || !isBytes32Hex(e.rawCaptureHash) || !isBytes32Hex(captured.blinding)) {
        return { part, reason: "its address, its hash or its blinding value does not parse" };
    }
    let hash: Hex;
    try {
        hash = canonicalContentHash(captured);
    } catch {
        return { part, reason: "it does not serialize" };
    }
    if (hash.toLowerCase() !== e.rawCaptureHash.toLowerCase()) {
        return { part, reason: "it does not hash to the raw capture hash it names" };
    }
    return { uri: e.uri, rawCaptureHash: e.rawCaptureHash, raw: captured };
}

/**
 * Check a copy of a wallet's holdings against the public data. `copy` is
 * the parsed copy: `chainId`, `address`, and the lists `entries` (reports),
 * `committed` (committed private clauses) and `captures` (raw device
 * captures). A list the copy lacks is read as empty.
 */
export function checkHoldings(copy: unknown, owner: HoldingsOwner, record: HoldingsPublicRecord): HoldingsCheck {
    const file = asRecord(copy);
    const out: HoldingsCheck = { refusal: null, reports: [], committed: [], captures: [], unread: [] };
    if (
        file.chainId !== owner.chainId ||
        typeof file.address !== "string" ||
        file.address.toLowerCase() !== owner.address.toLowerCase()
    ) {
        out.refusal = "This copy was made for another wallet or on another chain.";
        return out;
    }
    for (const raw of asList(file.entries)) {
        const r = checkReport(raw, record);
        if ("reason" in r) out.unread.push(r);
        else out.reports.push(r);
    }
    for (const raw of asList(file.committed)) {
        const c = checkCommitted(raw, record);
        if ("reason" in c) out.unread.push(c);
        else out.committed.push(c);
    }
    for (const raw of asList(file.captures)) {
        const c = checkCapture(raw);
        if ("reason" in c) out.unread.push(c);
        else out.captures.push(c);
    }
    return out;
}
