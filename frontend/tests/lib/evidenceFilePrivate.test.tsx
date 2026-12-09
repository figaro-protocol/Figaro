/**
 * The evidence file a party hands a forum holds what lets the forum recompute
 * each private fingerprint: each private clause's blinding value, and the
 * party's own kept private witness content (bytes and values), so the forum
 * hashes the content to its `contentRef` and rebuilds each clause leaf as the
 * hash appendix tells it to. Who holds the content decides what the file
 * holds: a party that holds a piece puts it in; a piece it does not hold (a
 * withheld clause, another party's private witness) is named as missing.
 *
 * The file marks which committed clauses are private, so a party that hands
 * it on sees what it discloses: a clause is private when its spec marks a
 * field `private`, or when its spec is not loaded; a field with no
 * disposition is public. The page says of each private clause whose content
 * it holds what it says of held private attestation content. The download
 * button tells the party, before the download, that the file holds its
 * private content and is its own to disclose.
 */
import React from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { keccak256, type Hex } from "viem";
import { buildOrderAgreement, computeCheckoutHash, publicForm, withClauseBlinding, type Agreement } from "@figaro-protocol/sdk";
import { encodeContentFromSpec } from "@figaro-protocol/sdk/clauses";
vi.mock("@react-pdf/renderer", () => {
    const passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement("div", null, children);
    return { Document: passthrough, Page: passthrough, View: passthrough, Text: passthrough, StyleSheet: { create: <T,>(s: T) => s } };
});

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/hooks/useProcessAgreements", () => ({ useAgreementsOfOrders: () => new Map() }));
vi.mock("@/lib/core/useWitnessHolder", () => ({ useWitnessHolder: () => null }));

import { buildAuditBundle } from "@/lib/data/audit/auditBundle";
import { extractClauseData } from "@/lib/data/audit/clauseDataExtract";
import { DownloadAuditBundleButton } from "@/components/runtime/DownloadAuditBundleButton";
import { AuditBundlePdf } from "@/lib/data/audit/pdfBundle";
import type { AttestationRecord } from "@/lib/core/attestationIndexer";
import { OrderState, type Order } from "@/lib/core/store";
import { getClauseSpec, loadClauseSpec, setClauseSpecFetcher, specSource } from "@/lib/shared/clauseSpecSource";
import { pinSpec } from "./primeClauseSpecs";

const BUYER = "0x00000000000000000000000000000000000000b1";
const SELLER = "0x00000000000000000000000000000000000000a1";
const BLINDING = `0x${"3c".repeat(32)}`;

const PRIVATE = pinSpec({
    clauseId: "test-evidence-private",
    version: 1,
    title: "Private grade",
    description: "A private committed value and a private witness stage.",
    fields: [
        { name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" },
        { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
    ],
    stages: {
        "1": [
            { name: "reading", type: "string", required: true, disposition: "private" },
            { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
        ],
    },
});

let agreement: Agreement;
let order: Order;
let witness: Hex;
let witnessValues: Record<string, unknown>;
let attestations: AttestationRecord[];

beforeAll(async () => {
    setClauseSpecFetcher(async () => PRIVATE.bytes);
    await loadClauseSpec(PRIVATE.clauseKey, "mem://evidence-private");
    const built = buildOrderAgreement(BUYER, SELLER, { [PRIVATE.clauseKey]: { grade: "b", blinding: BLINDING } }, specSource());
    agreement = built.agreement;
    order = {
        orderHash: `0x${"0a".repeat(32)}`, processId: `0x${"ab".repeat(32)}`, buyer: BUYER, seller: SELLER,
        checkoutHash: built.checkoutHash, runningTotal: 1n, payment: 1n, state: OrderState.Active,
        sellerBond: 2n, buyerBond: 2n, salt: 1n, commitDeadline: 1n,
    } as Order;
    witnessValues = { reading: "41.2", blinding: `0x${"c7".repeat(32)}` };
    witness = encodeContentFromSpec(getClauseSpec(PRIVATE.clauseKey)!, witnessValues, { stage: 1 });
    attestations = [{
        orderHash: order.orderHash, processId: order.processId, attester: SELLER, clauseId: PRIVATE.clauseKey,
        stage: 1, contentRef: keccak256(witness), transactionHash: null, blockNumber: 7,
    }];
});

describe("the evidence file, built by the party that holds the private content", () => {
    it("holds each private clause's blinding value, so the forum rebuilds the clause leaf", () => {
        const bundle = buildAuditBundle(order, agreement, attestations, { heldWitness: () => ({ content: witness, values: witnessValues }) });
        expect(bundle.clauseData.blindingValues).toEqual([{ clauseKey: PRIVATE.clauseKey, field: "blinding", value: BLINDING }]);
        expect(bundle.clauseData.clauses.map((c) => c.withheld)).toEqual([false]);
        // The clause's terms are listed without it, as every reader lists them.
        expect(JSON.stringify(bundle.clauseData.clauses)).not.toContain("3c3c");
    });

    it("holds its own private witness content, bytes and values, which hash to the attestation's contentRef", () => {
        const bundle = buildAuditBundle(order, agreement, attestations, { heldWitness: () => ({ content: witness, values: witnessValues }) });
        const [event] = bundle.processLogs.logs[0].events;
        expect(event.heldContent).toBe(witness);
        expect(keccak256(event.heldContent!)).toBe(event.contentRef);
        expect(event.heldValues).toEqual(witnessValues);
        expect(bundle.missing.filter((m) => m.part.includes(event.contentRef))).toEqual([]);
    });
});

describe("the evidence file, built by a reader that does not hold the private content", () => {
    it("names a withheld clause's content and blinding value as missing, and holds no blinding value", () => {
        const withheld = publicForm(agreement, specSource());
        const bundle = buildAuditBundle(order, withheld, attestations);
        expect(bundle.clauseData.blindingValues).toEqual([]);
        expect(bundle.missing).toContainEqual(expect.objectContaining({
            part: expect.stringContaining(`Content of private clause ${PRIVATE.clauseKey}`),
            reason: expect.stringMatching(/withheld.*blinding value/),
        }));
    });

    it("marks the withheld clause, so its place stays empty, and its page in the file does not say it was committed with no field values", () => {
        const bundle = buildAuditBundle(order, publicForm(agreement, specSource()), attestations);
        expect(bundle.clauseData.clauses.map((c) => c.withheld)).toEqual([true]);
        // The file's list of what it lacks takes each bundle's own list, as
        // the evidence file's builder gathers it (`auditBundlePdf.ts`).
        const { container } = render(
            <AuditBundlePdf data={{
                processId: order.processId, buyer: BUYER, missing: bundle.missing, generatedAt: new Date(0),
                perOrderBundles: [bundle], documents: [],
            } as unknown as Parameters<typeof AuditBundlePdf>[0]["data"]} />,
        );
        const text = container.textContent ?? "";
        container.remove();
        expect(text).toContain("Private grade");
        expect(text).not.toContain("Committed with no field values.");
        // The list names the withheld clause once, and nowhere else does.
        expect(text.split(`Content of private clause ${PRIVATE.clauseKey}`)).toHaveLength(2);
    });

    it("names a private witness it does not hold as missing", () => {
        const bundle = buildAuditBundle(order, agreement, attestations, { heldWitness: () => null });
        const [event] = bundle.processLogs.logs[0].events;
        expect(event.heldContent).toBeUndefined();
        expect(bundle.missing).toContainEqual(expect.objectContaining({
            part: expect.stringContaining(`Content of the private attestation of clause ${PRIVATE.clauseKey.toLowerCase()}, stage 1, contentRef ${keccak256(witness)}`),
        }));
    });
});

describe("the evidence file's pages show what its builder holds", () => {
    it("the clause-data page shows the blinding value, and the process-log page the held content's values and bytes", () => {
        const bundle = buildAuditBundle(order, agreement, attestations, { heldWitness: () => ({ content: witness, values: witnessValues }) });
        const { container } = render(
            <AuditBundlePdf data={{
                processId: order.processId, buyer: BUYER, missing: [], generatedAt: new Date(0),
                perOrderBundles: [bundle], documents: [],
            } as unknown as Parameters<typeof AuditBundlePdf>[0]["data"]} />,
        );
        const text = container.textContent ?? "";
        expect(text).toContain(BLINDING);
        expect(text).toContain("41.2");
        expect(text).toContain(witnessValues.blinding as string);
        expect(text).toContain(witness);
    });

    it("says of each private filing it holds whether its builder kept it when filing or received it from the counterparty", () => {
        const pdfText = (received: boolean) => {
            const bundle = buildAuditBundle(order, agreement, attestations, { heldWitness: () => ({ content: witness, values: witnessValues, received }) });
            expect(bundle.processLogs.logs[0].events[0].heldReceived).toBe(received);
            const { container } = render(
                <AuditBundlePdf data={{
                    processId: order.processId, buyer: BUYER, missing: [], generatedAt: new Date(0),
                    perOrderBundles: [bundle], documents: [],
                } as unknown as Parameters<typeof AuditBundlePdf>[0]["data"]} />,
            );
            const text = container.textContent ?? "";
            container.remove();
            return text;
        };
        // The seller attested; the buyer received a copy sealed to it.
        expect(pdfText(true)).toContain(`Copy received from the attester ${SELLER}, its counterparty on this order, and kept in the browser profile this file was built in.`);
        expect(pdfText(false)).toContain(`Copy kept in the browser profile this file was built in, when the attester ${SELLER} filed the attestation from it.`);
    });
});

const MARKED = pinSpec({
    clauseId: "test-evidence-marked-private",
    version: 1,
    title: "Private grade",
    description: "A private committed value.",
    fields: [
        { name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" },
        { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
    ],
});
const PUBLIC = pinSpec({
    clauseId: "test-evidence-public",
    version: 1,
    title: "Public note",
    description: "A field with no disposition.",
    fields: [{ name: "note", type: "string", required: true }],
});

const UNREAD = `0x${"ab".repeat(32)}` as Hex;
const HELD_LINE = "Private content of this clause, held by the builder of this file.";

let marked: Agreement;
let markedOrder: Order;

beforeAll(async () => {
    const bytes = new Map([[MARKED.clauseKey, MARKED.bytes], [PUBLIC.clauseKey, PUBLIC.bytes]]);
    setClauseSpecFetcher(async (uri) => bytes.get(uri as Hex)!);
    await loadClauseSpec(MARKED.clauseKey, MARKED.clauseKey);
    await loadClauseSpec(PUBLIC.clauseKey, PUBLIC.clauseKey);
    marked = buildOrderAgreement(BUYER, SELLER, {
        [MARKED.clauseKey]: withClauseBlinding(specSource(), MARKED.clauseKey, { grade: "b" }),
        [PUBLIC.clauseKey]: { note: "open" },
    }, specSource()).agreement;
    markedOrder = {
        orderHash: `0x${"cd".repeat(32)}`, processId: `0x${"ab".repeat(32)}`,
        buyer: BUYER, seller: SELLER, token: `0x${"33".repeat(20)}`,
        runningTotal: 1n, payment: 1n, state: OrderState.Active,
        sellerBond: 2n, buyerBond: 2n, salt: 1n, commitDeadline: 0n,
        checkoutHash: computeCheckoutHash(marked),
    };
});

const clauseOf = (doc: ReturnType<typeof extractClauseData>, key: Hex) => doc.clauses.find((c) => c.clauseKey === key)!;

function pageText(a: Agreement): string {
    const { container } = render(
        <AuditBundlePdf data={{
            processId: markedOrder.processId, buyer: BUYER, missing: [], generatedAt: new Date(0),
            perOrderBundles: [buildAuditBundle(markedOrder, a, [])], documents: [],
        }} />,
    );
    return container.textContent ?? "";
}

describe("the evidence file's clause data marks the private clauses", () => {
    it("marks a clause whose spec marks a field private, and not one whose field has no disposition", () => {
        const doc = extractClauseData(markedOrder, marked);
        expect(clauseOf(doc, MARKED.clauseKey)).toMatchObject({ private: true, privateFields: ["grade"], withheld: false });
        expect(clauseOf(doc, PUBLIC.clauseKey)).toMatchObject({ private: false, privateFields: [], withheld: false });
    });

    it("treats a clause whose spec is not loaded as private", () => {
        const unread: Agreement = { ...marked, clauses: [{ clause: UNREAD, data: { x: "1" } }] };
        expect(clauseOf(extractClauseData(markedOrder, unread), UNREAD).private).toBe(true);
    });

    it("the party's file says the private clause's content is private, once, and says nothing of the public clause", () => {
        const text = pageText(marked);
        expect(text.split(HELD_LINE)).toHaveLength(2);
        expect(text).toContain("Its private fields: grade.");
    });

    it("the public form withholds the private clause, so the file pinned in public carries no such line", () => {
        const pub = publicForm(marked, specSource());
        const doc = extractClauseData(markedOrder, pub);
        expect(clauseOf(doc, MARKED.clauseKey).withheld).toBe(true);
        expect(pageText(pub)).not.toContain(HELD_LINE);
    });
});

describe("the download button", () => {
    it("tells the party, before the download, that the file holds its private content and is its own to disclose", () => {
        const { getByTestId } = render(<DownloadAuditBundleButton processId={markedOrder.processId} orders={[markedOrder]} />);
        expect(getByTestId("download-audit-bundle-private-note").textContent)
            .toBe("This file holds the private content you keep, and it is yours to disclose.");
    });
});
