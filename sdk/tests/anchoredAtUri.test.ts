/**
 * A clause spec read at its registered URI is held to the bytes the
 * registrant pinned, `block` included. The clause key leaves the `block`
 * out, so `anchorClauseSpec` alone accepts a spec served with another
 * `block`; the sign gate reads that `block` (the designer's fills, the
 * field that pins the token). `anchorClauseSpecAtUri` checks the CID the
 * registered URI names as well.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { sha256 } from "viem";
import { describe, expect, it } from "vitest";
import {
    anchorClauseSpec,
    anchorClauseSpecAtUri,
    checkContentAddress,
    clauseSpecViewAtUri,
    computeClauseKey,
    parseProjectionHints,
} from "../src/index.js";

const SPEC_PATH = path.resolve(__dirname, "../../clauses/figaro-utility-token.json");
const registeredText = readFileSync(SPEC_PATH, "utf8");
const registered = JSON.parse(registeredText) as { block: { design: Record<string, unknown> } };
const clauseKey = computeClauseKey(registered);

/** The same spec with its `block` edited: the designer's fills dropped and
 *  the article changed. Its clause key is the registered one. */
const editedText = JSON.stringify({
    ...registered,
    block: { ...registered.block, design: { ...registered.block.design, article: "other", fills: [] } },
});

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** A CIDv1, raw codec, sha2-256, multibase base32: written here, apart from
 *  the module under test. */
function rawCidOf(bytes: Uint8Array): string {
    const cid = [0x01, 0x55, 0x12, 0x20, ...sha256(bytes, "bytes")];
    let out = "b";
    let value = 0;
    let bits = 0;
    for (const byte of cid) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            out += BASE32[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
        value &= (1 << bits) - 1;
    }
    if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
    return out;
}

const registeredUri = `ipfs://${rawCidOf(new TextEncoder().encode(registeredText))}`;

describe("anchorClauseSpecAtUri: the CID holds the block", () => {
    it("the key alone accepts the spec with an edited block", () => {
        expect(computeClauseKey(JSON.parse(editedText))).toBe(clauseKey);
        expect(anchorClauseSpec(editedText, clauseKey)).not.toBeNull();
    });

    it("anchors the pinned bytes at their CID", () => {
        const anchored = anchorClauseSpecAtUri(new TextEncoder().encode(registeredText), registeredUri, clauseKey);
        expect(anchored).not.toBeNull();
        expect(parseProjectionHints(anchored).designFills).toEqual(["currency"]);
        expect(anchorClauseSpecAtUri(registeredText, registeredUri, clauseKey)).not.toBeNull();
    });

    it("refuses the spec with an edited block at the registered URI", () => {
        expect(anchorClauseSpecAtUri(editedText, registeredUri, clauseKey)).toBeNull();
    });

    it("refuses the pinned bytes under another clause key", () => {
        const otherKey = `0x${"11".repeat(32)}`;
        expect(anchorClauseSpecAtUri(registeredText, registeredUri, otherKey)).toBeNull();
    });

    it("refuses a URI that names no CID it can recompute", () => {
        expect(anchorClauseSpecAtUri(registeredText, "https://example.invalid/spec.json", clauseKey)).toBeNull();
        expect(anchorClauseSpecAtUri(registeredText, `${registeredUri}/spec.json`, clauseKey)).toBeNull();
    });
});

describe("clauseSpecViewAtUri: the view a SpecSource serves", () => {
    it("carries the pinned block's hints", () => {
        const view = clauseSpecViewAtUri(registeredText, registeredUri, clauseKey);
        expect(view?.clauseKey).toBe(clauseKey);
        expect(view?.hints?.designFills).toEqual(["currency"]);
        expect(view?.hints?.article).toBe("denomination");
    });

    it("is null for the spec with an edited block", () => {
        expect(clauseSpecViewAtUri(editedText, registeredUri, clauseKey)).toBeNull();
    });

    it("is null for a spec pinned with a block it cannot read whole, and serves the same spec pinned with none", () => {
        const { block: _block, ...protocolHalf } = registered as Record<string, unknown>;
        const at = (doc: unknown) => {
            const text = JSON.stringify(doc);
            return clauseSpecViewAtUri(text, `ipfs://${rawCidOf(new TextEncoder().encode(text))}`, clauseKey);
        };
        const design = registered.block.design;
        expect(at({ ...protocolHalf, block: { design: { ...design, fills: ["currency", ""] } } })).toBeNull();
        expect(at({ ...protocolHalf, block: { design, checkout: { catalogueMeasures: { m: { combine: "sum" } } } } })).toBeNull();
        expect(at({ ...protocolHalf, block: { design } })?.hints?.designFills).toEqual(["currency"]);
        expect(at(protocolHalf)?.hints).toEqual({});
    });

    it("is null for pinned bytes that are not a clause spec", () => {
        const text = JSON.stringify({ hello: "world" });
        const uri = `ipfs://${rawCidOf(new TextEncoder().encode(text))}`;
        expect(clauseSpecViewAtUri(text, uri, computeClauseKey({ hello: "world" }))).toBeNull();
    });
});

describe("checkContentAddress", () => {
    // Kubo's `ipfs add` of the 12 bytes "hello world\n" gives this CIDv0.
    const hello = new TextEncoder().encode("hello world\n");
    const HELLO_CID_V0 = "QmT78zSuBmuS4z925WZfrqQ1qHaJ56DQaTfyMUF7F8ff5o";

    it("matches a CIDv0 UnixFS file", () => {
        expect(checkContentAddress(`ipfs://${HELLO_CID_V0}`, hello)).toBe("match");
        expect(checkContentAddress(`/ipfs/${HELLO_CID_V0}`, hello)).toBe("match");
    });

    it("finds a mismatch for other bytes", () => {
        expect(checkContentAddress(`ipfs://${HELLO_CID_V0}`, new TextEncoder().encode("hello world!"))).toBe("mismatch");
        expect(checkContentAddress(`ipfs://${rawCidOf(hello)}`, new TextEncoder().encode("hello world!"))).toBe("mismatch");
    });

    it("matches a CIDv1 raw block", () => {
        expect(checkContentAddress(rawCidOf(hello), hello)).toBe("match");
    });

    it("cannot verify a locator with no CID", () => {
        expect(checkContentAddress("https://example.invalid/x", hello)).toBe("unverifiable");
        expect(checkContentAddress("", hello)).toBe("unverifiable");
    });
});
