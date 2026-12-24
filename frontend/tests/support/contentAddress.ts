/**
 * The content address of a document's own bytes, as the site's readers
 * recompute it (`checkContentAddress`): a raw CIDv1 under sha2-256 in base 16,
 * `f01551220` and the digest. The one place the tests compute it, with the
 * gateway the content-address tests share. It registers no stand-in and
 * imports none of the site's modules, so any test or `vi.mock` factory imports it.
 */
import { createHash } from "node:crypto";
import { vi } from "vitest";

/** The CID of `bytes`: the address a node or a service answers for a one-chunk file. */
export const cidOf = (bytes: string | Uint8Array) => `f01551220${createHash("sha256").update(bytes).digest("hex")}`;

/** The URI a registrant records for `text`. */
export const uriOfText = (text: string) => `ipfs://${cidOf(text)}`;

/** Every gateway answers with `text`, whatever it was asked for, a fresh body
 *  per request. Returns the spy; `vi.restoreAllMocks()` takes it away. */
export function gatewayServes(text: string) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(text, { status: 200 }));
}
