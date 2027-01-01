/**
 * @figaro-protocol/sdk/signer — the socket wire protocol.
 *
 * JSON lines over a local UNIX socket: one request object per line, one
 * response per line, correlated by `id`. Quantities travel as strings
 * (decimal or 0x-hex) — the socket carries no BigInt and the parser strips
 * prototype-pollution keys before any shape check.
 */

import { bigintAsDecimal, isPlainRecord } from "../types.js";
import { strippingReviver } from "../safeJson.js";

const SIGNER_OPS = ["health", "signTypedData", "signTransaction", "signMessage"] as const;

/** The operations a client may ask of the daemon. */
export type SignerOp = (typeof SIGNER_OPS)[number];

const isSignerOp = (op: unknown): op is SignerOp => (SIGNER_OPS as readonly unknown[]).includes(op);

export interface WireRequest {
    id: number;
    op: SignerOp;
    params?: Record<string, unknown>;
}

export type WireResponse =
    | { id: number; ok: true; result: Record<string, unknown> }
    | { id: number; ok: false; error: string };

/** The longest request line the daemon reads, in characters. A line still
 *  open past it is refused and its connection closed: the daemon holds an
 *  unterminated line in memory, so without a bound one endless line from a
 *  sandboxed client exhausts the process that holds the key. A typed-data or
 *  transaction request is a few kilobytes; the bound leaves wide room. */
export const MAX_REQUEST_LINE_CHARS = 1 << 20;

/** Parse one request line. Returns null (never throws) on garbage — the
 *  daemon answers a parse failure with a correlated error when it can, and
 *  drops the line when it cannot. */
export function parseRequest(line: string): WireRequest | null {
    let raw: unknown;
    try {
        raw = JSON.parse(line, strippingReviver);
    } catch {
        return null;
    }
    if (!isPlainRecord(raw)) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "number" || !Number.isInteger(r.id)) return null;
    if (!isSignerOp(r.op)) return null;
    if (r.params !== undefined && !isPlainRecord(r.params)) {
        return null;
    }
    return { id: r.id, op: r.op, params: r.params as Record<string, unknown> | undefined };
}

/** Serialize with BigInt → decimal string, for both directions of the wire. */
export function wireStringify(value: unknown): string {
    return JSON.stringify(value, bigintAsDecimal);
}
