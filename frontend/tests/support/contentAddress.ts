/**
 * The content address of a document's own bytes, as the site's readers
 * recompute it (`checkContentAddress`): a raw CIDv1 under sha2-256 in base 16,
 * `f01551220` and the digest. The one place the tests compute it, with the
 * gateway the content-address tests share and the checks of a member
 * document's read (IPFS only, through the viewer's gateway). It registers no stand-in and
 * imports none of the site's modules, so any test or `vi.mock` factory imports it.
 */
import { createHash } from "node:crypto";
import { expect, vi } from "vitest";

/** A CID as a pinning service names an image, for a test that reads no bytes behind it. */
export const IMAGE_CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

/** A raw block's CIDv1 (`bafk…`), the form a JSON pin answers with. */
export const RAW_BLOCK_CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";

/** The CID of `bytes`: the address a node or a service answers for a one-chunk file. */
export const cidOf = (bytes: string | Uint8Array) => `f01551220${createHash("sha256").update(bytes).digest("hex")}`;

/** The URI a registrant records for `text`. */
export const uriOfText = (text: string) => `ipfs://${cidOf(text)}`;

/** Every gateway answers with `text`, whatever it was asked for, a fresh body
 *  per request. Returns the spy; `vi.restoreAllMocks()` takes it away. */
export function gatewayServes(text: string) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(text, { status: 200 }));
}

/** What the site's capped binary reader (`fetchCappedBinary`) answers for a
 *  gateway that serves exactly `text`. */
export const servedBytes = (text: string) => ({ ok: true, status: 200, statusText: "OK", bytes: new TextEncoder().encode(text) });

type Spy = { mock: { calls: unknown[][] } };

/** Runs `read` with the browser's own `fetch` answering `body`, then checks
 *  that no request left: neither through it nor through the stood-in gateway
 *  reader. An http(s) address a member chose is never fetched. */
export async function expectNoRequest(gatewayReader: Spy, body: string, read: () => Promise<void>): Promise<void> {
    const direct = vi.fn(async () => new Response(body));
    vi.stubGlobal("fetch", direct);
    try {
        await read();
        expect(gatewayReader).not.toHaveBeenCalled();
        expect(direct).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllGlobals();
    }
}

/** Checks that the stood-in gateway reader was asked once, for the CID `uri` names. */
export function expectGatewayRead(gatewayReader: Spy, uri: string): void {
    expect(gatewayReader).toHaveBeenCalledTimes(1);
    expect(String(gatewayReader.mock.calls[0][0])).toMatch(new RegExp(`/ipfs/${uri.slice("ipfs://".length)}$`));
}
