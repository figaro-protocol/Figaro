/**
 * The analyst reads each registered process design's utility-token pin with
 * the SDK's fold (`hydrateProcessDesign`, `designClauseSets`,
 * `readUtilityTokenPins`), the one the site reads it with: a design that pins
 * a token is never reported as pinning none because of where its entries'
 * fills land.
 *
 * The documents are handed over by stand-in readers in place of a gateway;
 * each registered agreement is still verified against its key, as shipped.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { agreementHashOf, computeClauseKey, readProjectionHints } from "@figaro-protocol/sdk";
import { parseClauseSpec } from "@figaro-protocol/sdk/clauses";
import { readDesigns } from "../analyst.mjs";

const TOKEN = "0x4444444444444444444444444444444444444444";
const DESIGN_HASH = `0x${"d5".repeat(32)}`;

// The repository's own denomination clause: the spec whose shape pins.
const rawSpec = JSON.parse(fs.readFileSync(new URL("../../../clauses/figaro-utility-token.json", import.meta.url), "utf-8"));
const PIN = computeClauseKey(rawSpec);
const view = { ...parseClauseSpec(rawSpec).spec, clauseKey: PIN, hints: readProjectionHints(rawSpec).hints };
const specs = { get: (key) => (key.toLowerCase() === PIN.toLowerCase() ? view : undefined), list: () => [view] };

/** A discovery graph of one registered design over registered agreements,
 *  and the readers that hand its documents over. */
function registry(design, registeredAgreements) {
    const byHash = new Map(registeredAgreements.map((doc) => [agreementHashOf(doc).toLowerCase(), doc]));
    return {
        discovery: {
            getProcessDesigns: () => [{ processDesignHash: DESIGN_HASH, contentURI: "ipfs://design" }],
            getAgreementBinding: (hash) => (byHash.has(hash.toLowerCase()) ? { agreementHash: hash, contentURI: hash } : undefined),
        },
        readers: {
            fetchDesign: async () => ({ processDesign: design }),
            fetchAgreement: async (binding) => ({ composed: byHash.get(binding.agreementHash.toLowerCase()) }),
        },
    };
}

test("a pin the registered agreement carries survives an entry that fills another field of the same clause", async () => {
    const registered = { clauses: { [PIN]: { currency: TOKEN } } };
    const design = { agreements: [{ id: "agreement-0", agreementHash: agreementHashOf(registered), clauses: { [PIN]: { note: "x" } } }] };
    const { discovery, readers } = registry(design, [registered]);
    const { pins } = await readDesigns(discovery, specs, readers);
    assert.deepEqual(pins, [TOKEN]);
});

test("a design whose pin clause also stands in an agreement is refused: no pin, and still listed for attribution", async () => {
    const registered = { clauses: { [PIN]: {} } };
    const design = {
        processClauses: { [PIN]: { currency: TOKEN } },
        agreements: [{ id: "agreement-0", agreementHash: agreementHashOf(registered), clauses: {} }],
    };
    const { discovery, readers } = registry(design, [registered]);
    const { pins, designs } = await readDesigns(discovery, specs, readers);
    assert.deepEqual(pins, []);
    assert.deepEqual(designs, [{ processDesignHash: DESIGN_HASH, agreementHashes: [agreementHashOf(registered)] }]);
});

test("one token pinned in two casings is one pin", async () => {
    const lower = { clauses: { [PIN]: { currency: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" } } };
    const upper = { clauses: { [PIN]: { currency: "0xABCDEFABCDEFABCDEFABCDEFABCDEFABCDEFABCD" }, } };
    const design = { agreements: [lower, upper].map((doc, i) => ({ id: `agreement-${i}`, agreementHash: agreementHashOf(doc), clauses: {} })) };
    const { discovery, readers } = registry(design, [lower, upper]);
    const { pins } = await readDesigns(discovery, specs, readers);
    assert.equal(pins.length, 1);
});

test("a design whose agreement is not registered contributes no pin and is still listed for attribution", async () => {
    const design = {
        processClauses: { [PIN]: { currency: TOKEN } },
        agreements: [{ id: "agreement-0", agreementHash: `0x${"a9".repeat(32)}`, clauses: {} }],
    };
    const { discovery, readers } = registry(design, []);
    const { pins, designs } = await readDesigns(discovery, specs, readers);
    assert.deepEqual(pins, []);
    assert.equal(designs.length, 1);
});
