import { describe, it, expect } from "vitest";
import { keccak256 } from "viem";
import { checkHoldings, type HoldingsPublicRecord, type ReportPlace } from "../src/derive/holdings.js";
import { canonicalContentHash, computeCheckoutHash, hashClauseData, type Agreement } from "../src/agreement.js";
import type { Address, Hex } from "../src/types.js";
import { CHAIN_ID } from "./parties.js";
import { upperHex } from "./hex.js";

const OWNER = { chainId: CHAIN_ID, address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address };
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

describe("checkHoldings — the edges of each check", () => {
    const BAD32 = [undefined, null, 5, "", "0x", `0x${"0d".repeat(31)}`, `0x${"0d".repeat(33)}`, `0x${"zz".repeat(32)}`];
    /** A record that finds the report's fingerprint at every place. */
    const anywhere: HoldingsPublicRecord = { ...record, contentRefsAt: () => [contentRef] };
    const entry = (over: Record<string, unknown> = {}) => ({ orderHash: ORDER, clauseId: CLAUSE, stage: 1, contentRef, content, received: false, ...over });
    const reports = (entries: unknown, rec: HoldingsPublicRecord = anywhere) => checkHoldings(copy({ entries, committed: [], captures: [] }), OWNER, rec);
    const committedOf = (committed: unknown, rec: HoldingsPublicRecord = record) => checkHoldings(copy({ entries: [], committed, captures: [] }), OWNER, rec);
    const capturesOf = (captures: unknown) => checkHoldings(copy({ entries: [], committed: [], captures }), OWNER, record);
    const EMPTY = { refusal: null, reports: [], committed: [], captures: [], unread: [] };
    const REFUSED = { ...EMPTY, refusal: "This copy was made for another wallet or on another chain." };

    it("refuses a copy that is no record, or whose chain or address is of another kind, and never throws", () => {
        for (const c of [null, undefined, 5, "copy", [], [copy()]]) expect(checkHoldings(c, OWNER, record)).toEqual(REFUSED);
        for (const over of [{ chainId: "31337" }, { chainId: undefined }, { address: undefined }, { address: 5 }, { address: null }, { address: [OWNER.address] }]) {
            expect(checkHoldings(copy(over), OWNER, record)).toEqual(REFUSED);
        }
    });

    it("reads the owner's address whatever its case, on either side", () => {
        expect(checkHoldings(copy({ address: upperHex(OWNER.address) }), OWNER, record).refusal).toBeNull();
        expect(checkHoldings(copy(), { ...OWNER, address: upperHex(OWNER.address) as Address }, record).refusal).toBeNull();
    });

    it("reads a list that is absent or no list as empty", () => {
        for (const list of [undefined, null, 5, "abc", { 0: entry(), length: 1 }, { length: 2 }]) {
            expect(checkHoldings(copy({ entries: list, committed: list, captures: list }), OWNER, anywhere)).toEqual(EMPTY);
        }
        expect(checkHoldings({ chainId: OWNER.chainId, address: OWNER.address }, OWNER, anywhere)).toEqual(EMPTY);
    });

    it("lists an item that is no record, a list carrying an item's fields included", () => {
        const noPlace = { part: "a report", reason: "its place or its fingerprint does not parse" };
        const items = [null, undefined, 5, "x", [], Object.assign([], entry())];
        expect(reports(items)).toEqual({ ...EMPTY, unread: items.map(() => noPlace) });
        const noClause = { part: "a committed private clause", reason: "its place does not parse" };
        const clauses = [null, 5, [], Object.assign([], { checkoutHash, clauseKey: CLAUSE, dataHash, clauseEntry: privateEntry })];
        expect(committedOf(clauses)).toEqual({ ...EMPTY, unread: clauses.map(() => noClause) });
        const noCapture = { part: "a raw device capture", reason: "its address, its hash or its blinding value does not parse" };
        const caps = [null, 5, [], Object.assign([], { uri: "ipfs://artifact", rawCaptureHash, raw })];
        expect(capturesOf(caps)).toEqual({ ...EMPTY, unread: caps.map(() => noCapture) });
    });

    it("keeps a report at stage 0 and at stage 255, and lists one at any other stage", () => {
        const kept = (stage: number) => ({ orderHash: ORDER, clauseId: CLAUSE, stage, contentRef, content, received: false });
        expect(reports([entry({ stage: 0 }), entry({ stage: 255 }), entry({ stage: 7 })]).reports).toEqual([kept(0), kept(255), kept(7)]);
        const unparsed = { part: "a report", orderHash: ORDER, reason: "its place or its fingerprint does not parse" };
        const stages = [256, -1, 1.5, "1", NaN, Infinity, null, undefined, true, 1n];
        expect(reports(stages.map((stage) => entry({ stage })))).toEqual({ ...EMPTY, unread: stages.map(() => unparsed) });
    });

    it("lists a report whose order, clause or fingerprint does not parse, each alone, with its order where that parses", () => {
        const reason = "its place or its fingerprint does not parse";
        for (const bad of BAD32) {
            expect(reports([entry({ orderHash: bad })])).toEqual({ ...EMPTY, unread: [{ part: "a report", reason }] });
            expect(reports([entry({ clauseId: bad })])).toEqual({ ...EMPTY, unread: [{ part: "a report", orderHash: ORDER, reason }] });
            expect(reports([entry({ contentRef: bad })])).toEqual({ ...EMPTY, unread: [{ part: "a report", orderHash: ORDER, reason }] });
        }
    });

    it("lists a report whose content is no whole number of hex bytes, and keeps one in upper case and an empty one", () => {
        const noHash = { part: "a report", orderHash: ORDER, reason: "its bytes do not hash to its fingerprint" };
        const bad = [undefined, null, 5, "", "68656c6c6f", "0x6", "0x68656c6c6", "0xzz", "0x68656c6c6f ", " 0x68656c6c6f", "0x68656c6c6fzz", ["0x68656c6c6f"]];
        expect(reports(bad.map((c) => entry({ content: c })))).toEqual({ ...EMPTY, unread: bad.map(() => noHash) });
        expect(reports([entry({ content: "0x68656C6C6F" })]).reports).toEqual([entry({ content: "0x68656C6C6F" })]);
        const emptyRef = keccak256("0x");
        expect(reports([entry({ content: "0x", contentRef: emptyRef })], { ...record, contentRefsAt: () => [emptyRef] }).reports)
            .toEqual([entry({ content: "0x", contentRef: emptyRef })]);
    });

    it("finds a report's fingerprint among several at its place, whatever the case on either side", () => {
        const other = `0x${"ee".repeat(32)}` as Hex;
        expect(reports([entry()], { ...record, contentRefsAt: () => [other, contentRef] }).reports).toHaveLength(1);
        expect(reports([entry()], { ...record, contentRefsAt: () => [upperHex(contentRef) as Hex] }).reports).toHaveLength(1);
        expect(reports([entry({ contentRef: upperHex(contentRef) })], { ...record, contentRefsAt: () => [contentRef] }).reports)
            .toEqual([entry({ contentRef: upperHex(contentRef) })]);
        expect(reports([entry()], { ...record, contentRefsAt: () => [other] }))
            .toEqual({ ...EMPTY, unread: [{ part: "a report", orderHash: ORDER, reason: "no attestation at its order, clause and stage carries its fingerprint" }] });
        expect(reports([entry()], { ...record, contentRefsAt: () => [] }).reports).toEqual([]);
    });

    it("asks the record for the report's own place", () => {
        const asked: ReportPlace[] = [];
        reports([entry({ stage: 9 })], { ...record, contentRefsAt: (p) => { asked.push(p); return [contentRef]; } });
        expect(asked).toEqual([{ orderHash: ORDER, clauseId: CLAUSE, stage: 9 }]);
    });

    it("marks a report as received only where the copy says true", () => {
        const flags = [true, false, "true", 1, undefined, null, {}];
        expect(reports(flags.map((received) => entry({ received }))).reports.map((r) => r.received))
            .toEqual([true, false, false, false, false, false, false]);
    });

    it("lists a committed clause whose agreement, key or data hash does not parse, each alone", () => {
        const unparsed = { part: "a committed private clause", reason: "its place does not parse" };
        const whole = { checkoutHash, clauseKey: CLAUSE, dataHash, clauseEntry: privateEntry };
        for (const bad of BAD32) {
            for (const k of ["checkoutHash", "clauseKey", "dataHash"]) {
                expect(committedOf([{ ...whole, [k]: bad }])).toEqual({ ...EMPTY, unread: [unparsed] });
            }
        }
    });

    it("lists a committed clause with no values, with a data hash beside its values, or with a key that is no string", () => {
        const noHash = { part: "a committed private clause", reason: "its values do not hash to its data hash under its clause key" };
        const whole = { checkoutHash, clauseKey: CLAUSE, dataHash };
        const entries = [
            undefined, null, 5, {},
            { clause: CLAUSE },
            { clause: CLAUSE, dataHash },
            { ...privateEntry, dataHash },
            { ...privateEntry, dataHash: null },
            { ...privateEntry, clause: 5 },
            { ...privateEntry, clause: undefined },
            { data: privateEntry.data },
            { clause: CLAUSE, data: { price: 1n } },
        ];
        expect(committedOf(entries.map((clauseEntry) => ({ ...whole, clauseEntry })))).toEqual({ ...EMPTY, unread: entries.map(() => noHash) });
    });

    it("lists a committed clause that hashes to its data hash under another key, and keeps one whose key and hash differ in case alone", () => {
        const otherKey = `0x${"c2".repeat(32)}` as Hex;
        expect(committedOf([{ checkoutHash, clauseKey: otherKey, dataHash, clauseEntry: privateEntry }])).toEqual({
            ...EMPTY, unread: [{ part: "a committed private clause", reason: "its values do not hash to its data hash under its clause key" }],
        });
        const upper = { checkoutHash, clauseKey: upperHex(CLAUSE), dataHash: upperHex(dataHash), clauseEntry: privateEntry };
        expect(committedOf([upper])).toEqual({ ...EMPTY, committed: [upper] });
    });

    it("lists a committed clause whose agreement's public form is absent, null, or hashes to another checkoutHash", () => {
        const notRead = { part: "a committed private clause", reason: "the public form of its agreement was not read, or does not hash to its checkoutHash" };
        const whole = { checkoutHash, clauseKey: CLAUSE, dataHash, clauseEntry: privateEntry };
        const otherForm = { clauses: [{ clause: CLAUSE, dataHash: `0x${"ab".repeat(32)}` }] };
        for (const fetched of [undefined, null, otherForm, "form", 5]) {
            expect(committedOf([whole], { ...record, publicAgreementOf: () => fetched })).toEqual({ ...EMPTY, unread: [notRead] });
        }
    });

    it("keeps a committed clause only where its agreement withholds that key with that data hash", () => {
        const otherKey = `0x${"c2".repeat(32)}` as Hex;
        const otherHash = `0x${"ab".repeat(32)}` as Hex;
        const notWithheld = { part: "a committed private clause", reason: "its agreement withholds no clause with this key and data hash" };
        const whole = (h: Hex) => ({ checkoutHash: h, clauseKey: CLAUSE, dataHash, clauseEntry: privateEntry });
        const formOf = (clauses: unknown[]) => {
            const form = { clauses } as unknown as Agreement;
            return { form, hash: computeCheckoutHash(form) };
        };
        const check = (clauses: unknown[]) => {
            const { form, hash } = formOf(clauses);
            return committedOf([whole(hash)], { ...record, publicAgreementOf: () => form });
        };
        // The key with another data hash; another key with this data hash; the key with its values in the open.
        expect(check([{ clause: CLAUSE, dataHash: otherHash }])).toEqual({ ...EMPTY, unread: [notWithheld] });
        expect(check([{ clause: otherKey, dataHash }])).toEqual({ ...EMPTY, unread: [notWithheld] });
        expect(check([{ clause: CLAUSE, dataHash: otherHash }, { clause: otherKey, dataHash }])).toEqual({ ...EMPTY, unread: [notWithheld] });
        expect(check([{ clause: CLAUSE, data: { price: "120" } }])).toEqual({ ...EMPTY, unread: [notWithheld] });
        // The clause withheld, after another clause.
        expect(check([{ clause: otherKey, dataHash: otherHash }, { clause: CLAUSE, dataHash }]).committed).toHaveLength(1);
    });

    it("lists a capture whose address, hash or blinding value does not parse, each alone", () => {
        const unparsed = { part: "a raw device capture", reason: "its address, its hash or its blinding value does not parse" };
        const whole = { uri: "ipfs://artifact", rawCaptureHash, raw };
        const bad = [
            ...[undefined, null, 5, "", ["ipfs://artifact"]].map((uri) => ({ ...whole, uri })),
            ...BAD32.map((h) => ({ ...whole, rawCaptureHash: h })),
            ...BAD32.map((blinding) => ({ ...whole, raw: { ...raw, blinding } })),
            ...[undefined, null, 5, "raw", [raw]].map((r) => ({ ...whole, raw: r })),
        ];
        expect(capturesOf(bad)).toEqual({ ...EMPTY, unread: bad.map(() => unparsed) });
    });

    it("keeps a capture with its address, its hash and its raw record, whatever the case of the hash it names", () => {
        expect(capturesOf([{ uri: "ipfs://artifact", cid: "artifact", rawCaptureHash, raw }]))
            .toEqual({ ...EMPTY, captures: [{ uri: "ipfs://artifact", rawCaptureHash, raw }] });
        expect(capturesOf([{ uri: "u", rawCaptureHash: upperHex(rawCaptureHash), raw }]))
            .toEqual({ ...EMPTY, captures: [{ uri: "u", rawCaptureHash: upperHex(rawCaptureHash), raw }] });
        expect(capturesOf([{ uri: "u", rawCaptureHash: `0x${"ab".repeat(32)}`, raw }]))
            .toEqual({ ...EMPTY, unread: [{ part: "a raw device capture", reason: "it does not hash to the raw capture hash it names" }] });
    });

    it("lists a capture that does not serialize", () => {
        expect(capturesOf([{ uri: "u", rawCaptureHash, raw: { ...raw, count: 1n } }]))
            .toEqual({ ...EMPTY, unread: [{ part: "a raw device capture", reason: "it does not serialize" }] });
    });

    it("refuses a copy made for a wallet whose address sorts before the owner's, or after it", () => {
        for (const address of ["0x0000000000000000000000000000000000000001", "0xffffffffffffffffffffffffffffffffffffffff"]) {
            expect(checkHoldings(copy({ address }), OWNER, record)).toEqual(REFUSED);
        }
    });

    it("lists a function that carries a report's fields", () => {
        const item = Object.assign(() => undefined, entry());
        expect(reports([item])).toEqual({ ...EMPTY, unread: [{ part: "a report", reason: "its place or its fingerprint does not parse" }] });
    });

    it("lists a report whose place carries only fingerprints that sort before its own, or after it", () => {
        const notThere = { part: "a report", orderHash: ORDER, reason: "no attestation at its order, clause and stage carries its fingerprint" };
        for (const other of [`0x${"00".repeat(31)}01`, `0x${"ff".repeat(32)}`] as Hex[]) {
            expect(reports([entry()], { ...record, contentRefsAt: () => [other] })).toEqual({ ...EMPTY, unread: [notThere] });
        }
    });

    it("lists a committed clause whose named data hash or key sorts before the real one, or after it", () => {
        const noHash = { part: "a committed private clause", reason: "its values do not hash to its data hash under its clause key" };
        for (const other of [`0x${"00".repeat(31)}01`, `0x${"ff".repeat(32)}`] as Hex[]) {
            expect(committedOf([{ checkoutHash, clauseKey: CLAUSE, dataHash: other, clauseEntry: privateEntry }])).toEqual({ ...EMPTY, unread: [noHash] });
            expect(committedOf([{ checkoutHash, clauseKey: other, dataHash, clauseEntry: privateEntry }])).toEqual({ ...EMPTY, unread: [noHash] });
        }
    });

    it("keeps no committed clause on a withheld clause whose key or data hash sorts before its own, or after it", () => {
        const notWithheld = { part: "a committed private clause", reason: "its agreement withholds no clause with this key and data hash" };
        for (const other of [`0x${"00".repeat(31)}01`, `0x${"ff".repeat(32)}`] as Hex[]) {
            for (const clauses of [[{ clause: other, dataHash }], [{ clause: CLAUSE, dataHash: other }]]) {
                const form = { clauses } as unknown as Agreement;
                const hash = computeCheckoutHash(form);
                expect(committedOf([{ checkoutHash: hash, clauseKey: CLAUSE, dataHash, clauseEntry: privateEntry }], { ...record, publicAgreementOf: () => form }))
                    .toEqual({ ...EMPTY, unread: [notWithheld] });
            }
        }
    });

    it("keeps the items of each list in the copy's order, the listed ones after one another", () => {
        const out = checkHoldings(copy({
            entries: [entry({ stage: 2 }), null, entry({ stage: 3 })],
            committed: [null],
            captures: [null],
        }), OWNER, anywhere);
        expect(out.reports.map((r) => r.stage)).toEqual([2, 3]);
        expect(out.unread.map((u) => u.part)).toEqual(["a report", "a committed private clause", "a raw device capture"]);
    });
});
