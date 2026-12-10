import { describe, it, expect } from "vitest";
import { keccak256 } from "viem";
import { checkHoldings, type HoldingsPublicRecord, type ReportPlace } from "../src/derive/holdings.js";
import { canonicalContentHash, computeCheckoutHash, hashClauseData, type Agreement } from "../src/agreement.js";
import type { Address, Hex } from "../src/types.js";

const OWNER = { chainId: 31337, address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address };
const CLAUSE = `0x${"c1".repeat(32)}` as Hex;
const ORDER = `0x${"0d".repeat(32)}` as Hex;
const OTHER_ORDER = `0x${"0e".repeat(32)}` as Hex;

// A committed private clause, the public form that withholds it, and its checkoutHash.
const privateEntry = { clause: CLAUSE, data: { price: "120", blinding: `0x${"77".repeat(32)}` } };
const dataHash = hashClauseData(privateEntry);
const publicForm = { clauses: [{ clause: CLAUSE, dataHash }] } as unknown as Agreement;
const checkoutHash = computeCheckoutHash(publicForm);

// A report, filed at ORDER, clause CLAUSE, stage 1.
const content = "0x68656c6c6f" as Hex;
const contentRef = keccak256(content);

// A raw capture with its blinding value.
const raw = { kind: "geolocation-cross-check", capturedAt: 1, blinding: `0x${"42".repeat(32)}` };
const rawCaptureHash = canonicalContentHash(raw);

const record: HoldingsPublicRecord = {
    contentRefsAt: (p: ReportPlace) =>
        p.orderHash === ORDER && p.clauseId === CLAUSE && p.stage === 1 ? [contentRef] : [],
    publicAgreementOf: (h: Hex) => (h === checkoutHash ? publicForm : undefined),
};

function copy(overrides: Record<string, unknown> = {}) {
    return {
        chainId: OWNER.chainId,
        address: OWNER.address,
        entries: [{ orderHash: ORDER, clauseId: CLAUSE, stage: 1, contentRef, content, received: false }],
        committed: [{ checkoutHash, clauseKey: CLAUSE, dataHash, clauseEntry: privateEntry }],
        captures: [{ uri: "ipfs://artifact", cid: "artifact", rawCaptureHash, raw }],
        ...overrides,
    };
}

describe("checkHoldings", () => {
    it("keeps every item that checks against its fingerprint and its place", () => {
        const out = checkHoldings(copy(), OWNER, record);
        expect(out.refusal).toBeNull();
        expect(out.unread).toEqual([]);
        expect(out.reports).toHaveLength(1);
        expect(out.committed).toEqual([{ checkoutHash, clauseKey: CLAUSE, dataHash, clauseEntry: privateEntry }]);
        expect(out.captures.map((c) => c.uri)).toEqual(["ipfs://artifact"]);
    });

    it("refuses a tampered committed clause and lists it", () => {
        const tampered = { ...privateEntry, data: { ...privateEntry.data, price: "90" } };
        const out = checkHoldings(copy({ committed: [{ checkoutHash, clauseKey: CLAUSE, dataHash, clauseEntry: tampered }] }), OWNER, record);
        expect(out.committed).toEqual([]);
        expect(out.unread).toEqual([expect.objectContaining({ part: "a committed private clause", reason: expect.stringContaining("do not hash") })]);
    });

    it("refuses a committed clause whose agreement's public form was not read", () => {
        const unreadRecord = { ...record, publicAgreementOf: () => undefined };
        const out = checkHoldings(copy(), OWNER, unreadRecord);
        expect(out.committed).toEqual([]);
        expect(out.unread).toEqual([expect.objectContaining({ reason: expect.stringContaining("public form") })]);
    });

    it("refuses a report filed for the wrong place and lists it", () => {
        const misplaced = [{ orderHash: OTHER_ORDER, clauseId: CLAUSE, stage: 1, contentRef, content, received: false }];
        const out = checkHoldings(copy({ entries: misplaced }), OWNER, record);
        expect(out.reports).toEqual([]);
        expect(out.unread).toEqual([expect.objectContaining({ orderHash: OTHER_ORDER, reason: expect.stringContaining("no attestation") })]);
    });

    it("refuses a report whose bytes were changed", () => {
        const changed = [{ orderHash: ORDER, clauseId: CLAUSE, stage: 1, contentRef, content: "0x68656c6c6e", received: false }];
        const out = checkHoldings(copy({ entries: changed }), OWNER, record);
        expect(out.reports).toEqual([]);
        expect(out.unread[0]!.reason).toContain("do not hash");
    });

    it("refuses a raw capture that no longer hashes to the hash it names", () => {
        const out = checkHoldings(copy({ captures: [{ uri: "ipfs://artifact", rawCaptureHash, raw: { ...raw, capturedAt: 2 } }] }), OWNER, record);
        expect(out.captures).toEqual([]);
        expect(out.unread).toHaveLength(1);
    });

    it("refuses a copy made for another wallet or another chain, and reads nothing of it", () => {
        for (const other of [
            copy({ address: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }),
            copy({ chainId: 1 }),
        ]) {
            const out = checkHoldings(other, OWNER, record);
            expect(out.refusal).toMatch(/another wallet or on another chain/);
            expect(out.reports).toEqual([]);
            expect(out.committed).toEqual([]);
            expect(out.captures).toEqual([]);
        }
    });
});
