/**
 * Registry-anchored documents, read through a gateway that serves whatever it
 * likes: the anchored bytes pass, anything else reads as absence. The gateway
 * here is a local server standing in for an untrusted one.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256, toBytes } from "viem";
import { agreementHashOf, canonicalize, computeClauseKey, processDesignHashOf } from "@figaro-protocol/sdk";
import { fetchAnchoredClauseSpec, fetchAnchoredRegisteredAgreement, fetchAnchoredProcessDesign } from "../anchoredContent.mjs";
import { fetchIpfsBytes } from "../ipfsRead.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The bytes a clause is pinned as — its canonical serialization, `block`
// included — and its key, keccak256 of the canonical spec without `block`.
const SPEC = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "..", "clauses", "figaro-commerce.json"), "utf8"));
const SPEC_TEXT = canonicalize(SPEC);
const SPEC_KEY = computeClauseKey(SPEC);
const COMMERCE = SPEC_KEY;
const COMPOSED = { name: "One order", clauses: { [COMMERCE]: {} } };
const PROCESS_DESIGN = {
    agreements: [{ id: "agreement-0", agreementHash: agreementHashOf(COMPOSED), clauses: {}, follows: [] }],
};

/** The CID-shaped name a fixture document is served under: the reader
 *  refuses a URI that names no CID (the SDK's `cidOfUri`). */
const toCid = (name) => `bafyfix${name.toLowerCase()}`;

/** A gateway serving `bodies[name]` at /ipfs/<toCid(name)>; anything else 404s. */
async function gateway(bodies) {
    const byCid = Object.fromEntries(Object.entries(bodies).map(([name, body]) => [toCid(name), body]));
    const server = http.createServer((req, res) => {
        const cid = req.url.replace(/^\/ipfs\//, "");
        if (!(cid in byCid)) { res.statusCode = 404; return res.end(); }
        res.end(byCid[cid]);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test("a clause spec whose protocol half hashes to its key is read, in any byte form and with any block", async () => {
    const gw = await gateway({ spec: SPEC_TEXT });
    try {
        const clause = { contentURI: `ipfs://${toCid("spec")}`, clauseKey: SPEC_KEY };
        const hit = await fetchAnchoredClauseSpec(clause, { gateways: [gw.url] });
        assert.equal(hit.absent, undefined, hit.absent);
        assert.equal(hit.raw.clauseId, "figaro-commerce");
        assert.equal(hit.text, SPEC_TEXT);
        assert.notEqual(keccak256(toBytes(SPEC_TEXT)), SPEC_KEY);
    } finally { await gw.close(); }
    const restyled = canonicalize({ ...SPEC, block: { ...SPEC.block, design: { ...SPEC.block.design, article: "another-article" } } });
    const gw2 = await gateway({ pretty: JSON.stringify(SPEC, null, 2), restyled });
    try {
        for (const cid of ["pretty", "restyled"]) {
            const hit = await fetchAnchoredClauseSpec({ contentURI: `ipfs://${toCid(cid)}`, clauseKey: SPEC_KEY }, { gateways: [gw2.url] });
            assert.equal(hit.absent, undefined, hit.absent);
            assert.equal(hit.raw.clauseId, "figaro-commerce");
        }
    } finally { await gw2.close(); }
});

test("a clause spec a gateway substituted reads as absence", async () => {
    // One field changed: valid JSON, a valid-looking spec, not the anchored one.
    const forged = canonicalize({ ...SPEC, description: "the gateway's own text" });
    const gw = await gateway({ spec: forged, notjson: "<html>not a spec</html>" });
    try {
        const clause = { contentURI: `ipfs://${toCid("spec")}`, clauseKey: SPEC_KEY };
        const hit = await fetchAnchoredClauseSpec(clause, { gateways: [gw.url] });
        assert.match(hit.absent, /not the spec the clause key 0x[0-9a-f]+ names/);
        assert.equal(hit.raw, undefined);

        const notJsonText = "<html>not a spec</html>";
        const notJson = await fetchAnchoredClauseSpec({ contentURI: `ipfs://${toCid("notjson")}`, clauseKey: keccak256(toBytes(notJsonText)) }, { gateways: [gw.url] });
        assert.match(notJson.absent, /not the spec the clause key/);
        const missing = await fetchAnchoredClauseSpec({ ...clause, contentURI: `ipfs://${toCid("missing")}` }, { gateways: [gw.url] });
        assert.equal(missing.absent, "not served");
    } finally { await gw.close(); }
});

test("a process design that hashes to its process design hash is read; a substituted one is absence", async () => {
    const forged = { agreements: [{ ...PROCESS_DESIGN.agreements[0], follows: ["agreement-9"] }] };
    const gw = await gateway({ t: JSON.stringify(PROCESS_DESIGN), forged: JSON.stringify(forged), notProcessDesign: "{\"x\":1}" });
    try {
        const processDesign = { contentURI: `ipfs://${toCid("t")}`, processDesignHash: processDesignHashOf(PROCESS_DESIGN) };
        const hit = await fetchAnchoredProcessDesign(processDesign, { gateways: [gw.url] });
        assert.equal(hit.absent, undefined, hit.absent);
        assert.deepEqual(hit.processDesign.agreements[0].id, "agreement-0");

        const swapped = await fetchAnchoredProcessDesign({ ...processDesign, contentURI: `ipfs://${toCid("forged")}` }, { gateways: [gw.url] });
        assert.match(swapped.absent, /the registry anchors/);
        const notProcessDesign = await fetchAnchoredProcessDesign({ ...processDesign, contentURI: `ipfs://${toCid("notProcessDesign")}` }, { gateways: [gw.url] });
        assert.equal(notProcessDesign.absent, "not a process design");
    } finally { await gw.close(); }
});

test("a registered agreement whose { clauses } key to its agreement hash is read, editorial prose aside; another is absence", async () => {
    const forged = { ...COMPOSED, clauses: { ...COMPOSED.clauses, [COMMERCE]: { lineItems: [] } } };
    const gw = await gateway({
        g: JSON.stringify(COMPOSED), renamed: JSON.stringify({ ...COMPOSED, name: "Renamed" }),
        forged: JSON.stringify(forged), notAgreement: "{\"x\":1}",
    });
    try {
        const agreement = { contentURI: `ipfs://${toCid("g")}`, agreementHash: agreementHashOf(COMPOSED) };
        const hit = await fetchAnchoredRegisteredAgreement(agreement, { gateways: [gw.url] });
        assert.equal(hit.absent, undefined, hit.absent);
        assert.deepEqual(hit.composed.clauses, COMPOSED.clauses);
        const renamed = await fetchAnchoredRegisteredAgreement({ ...agreement, contentURI: `ipfs://${toCid("renamed")}` }, { gateways: [gw.url] });
        assert.equal(renamed.absent, undefined, renamed.absent);

        const swapped = await fetchAnchoredRegisteredAgreement({ ...agreement, contentURI: `ipfs://${toCid("forged")}` }, { gateways: [gw.url] });
        assert.match(swapped.absent, /the registry anchors/);
        const notAgreement = await fetchAnchoredRegisteredAgreement({ ...agreement, contentURI: `ipfs://${toCid("notAgreement")}` }, { gateways: [gw.url] });
        assert.equal(notAgreement.absent, "not a registered agreement");
        const missing = await fetchAnchoredRegisteredAgreement({ ...agreement, contentURI: `ipfs://${toCid("missing")}` }, { gateways: [gw.url] });
        assert.equal(missing.absent, "not served");
    } finally { await gw.close(); }
});

test("the parse strips prototype keys from an anchored document", async () => {
    // The anchor proves the registrant published these bytes, not that they
    // are harmless: a hostile process design anchored under its own hash still
    // reaches no prototype.
    const hostileText = '{"agreements":[],"__proto__":{"polluted":true}}';
    const hostile = JSON.parse(hostileText);
    const gw = await gateway({ h: hostileText });
    try {
        const hit = await fetchAnchoredProcessDesign(
            { contentURI: `ipfs://${toCid("h")}`, processDesignHash: processDesignHashOf(hostile) },
            { gateways: [gw.url] },
        );
        assert.equal(({}).polluted, undefined);
        if (!hit.absent) assert.equal(Object.prototype.hasOwnProperty.call(hit.processDesign, "__proto__"), false);
    } finally { await gw.close(); }
});

test("a gateway body past the size cap is cut off AT the cap, never buffered whole", async () => {
    // A permissionless registrant can point a clause at any CID, and the
    // analyst fetches every clause on every sync: a gateway serving an
    // endless body must cost the reader the cap, not its memory.
    const CAP = 64 * 1024;
    const CHUNK = Buffer.alloc(16 * 1024, 0x61);
    let written = 0;
    let finished = null;
    const server = http.createServer((req, res) => {
        if (req.url.endsWith("/declared")) {
            res.writeHead(200, { "content-length": String(10 * 1024 * 1024 * 1024) });
            res.write(CHUNK);
            return; // never ends: the declared length alone must refuse it
        }
        res.writeHead(200); // chunked: no declared length to refuse on
        const pump = () => {
            while (!res.destroyed && written < 512 * 1024 * 1024) {
                written += CHUNK.length;
                if (!res.write(CHUNK)) return res.once("drain", pump);
            }
        };
        res.on("close", () => { finished = written; });
        pump();
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const gw = `http://127.0.0.1:${server.address().port}`;
    try {
        await assert.rejects(fetchIpfsBytes("endless", { gateways: [gw], maxBytes: CAP }), /more than the 65536-byte cap/);
        while (finished === null) await new Promise((r) => setTimeout(r, 10));
        // The socket closes within a few socket buffers of the cap, nowhere
        // near the 512 MiB the server was ready to send.
        assert.ok(finished < 16 * 1024 * 1024, `the reader drew ${finished} bytes before stopping`);
        await assert.rejects(fetchIpfsBytes("declared", { gateways: [gw], maxBytes: CAP }), /more than the 65536-byte cap/);
    } finally {
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
    }
});
