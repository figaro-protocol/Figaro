/**
 * A member's documents (profile, catalog, branding) are read through one
 * fetcher, and the registry holds only their URI. The fetcher holds the bytes
 * a gateway serves to the CID that URI names: bytes that hash to it are read,
 * any other bytes read as no document, so a gateway cannot put words in a
 * member's mouth. The CID here is the base16 CIDv1 raw sha2-256 form
 * (`f01551220` + the digest), the form `checkContentAddress` recomputes for a
 * one-block pin.
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUriFetcher } from "@/lib/registries/uriFetcher";

/** The URI a member records for `bytes`: their raw CIDv1 in base16. */
function uriOf(bytes: string): string {
    return `ipfs://f01551220${createHash("sha256").update(bytes).digest("hex")}`;
}

/** Every gateway answers with `bytes`, whatever it was asked for. */
function gatewayServes(bytes: string): void {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(bytes, { status: 200 })));
}

const fetcher = () => createUriFetcher<{ name: string }>({
    parse: (doc) => (doc && typeof (doc as { name?: unknown }).name === "string" ? (doc as { name: string }) : null),
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("a member document is read only when its bytes are the content its URI names", () => {
    it("reads the document whose bytes hash to the URI's CID", async () => {
        const doc = JSON.stringify({ name: "the member's own words" });
        gatewayServes(doc);
        expect(await fetcher().fetch(uriOf(doc))).toEqual({ name: "the member's own words" });
    });

    it("reads no document when the gateway serves other bytes under the CID", async () => {
        const pinned = JSON.stringify({ name: "the member's own words" });
        gatewayServes(JSON.stringify({ name: "words the gateway chose" }));
        expect(await fetcher().fetch(uriOf(pinned))).toBeNull();
    });

    it("reads no document under a URI that names no CID the frontend can recompute", async () => {
        gatewayServes(JSON.stringify({ name: "anything" }));
        expect(await fetcher().fetch("ipfs://not-a-cid")).toBeNull();
    });
});
