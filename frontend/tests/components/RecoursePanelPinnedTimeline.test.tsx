/**
 * The evidence file `RecoursePanel` pins carries the real process timeline,
 * read from the chain's events, and that timeline names each private witness
 * by its fingerprint alone.
 *
 * The timeline builder (`buildProcessTimeline`) is not doubled: it reads the
 * Core's `OrderCommitted` and the coordinator's `Attestation` through the
 * event cache's scan, which answers the decoded rows a node's logs carry
 * (`coreLogs.ts`), and the block timestamps and token decimals from the
 * page's client. The witnesses' contents and blinding values are held by
 * this browser (the held-content reader), so a file that copied what the
 * browser holds into the timeline would carry them.
 *
 * Only the renderer is replaced, by one that writes the data the PDF would
 * print as the blob.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { decodeEventLog, encodeAbiParameters, keccak256 } from "viem";
import { CORE_ABI, type Agreement, type Hex } from "@figaro-protocol/sdk";
import type { Order } from "@/lib/core/store";
import { loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";
import { pinSpec } from "../lib/primeClauseSpecs";
import { attestationLog, orderCommittedLog, type FixtureLog } from "../lib/__fixtures__/coreLogs";

const m = vi.hoisted(() => ({
    blobs: [] as Blob[],
    byRef: new Map<string, { content: `0x${string}`; values: Record<string, unknown>; received: boolean }>(),
    agreements: new Map<string, unknown>(),
    logs: [] as Array<{ address: string; eventName: string; rows: unknown[] }>,
    CORE: "0x00000000000000000000000000000000000c0e01",
    COORDINATOR: "0x00000000000000000000000000000000000a7701",
    CLIENT: {
        getChainId: async () => (await import("@/lib/shared/chains")).activeChain.id,
        getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: 1_700_000_000n + blockNumber }),
        readContract: async () => 6,
    },
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => m.CLIENT }));
vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    ...(await import("../support/historyViewMock")).historyViewMock(() => m.CLIENT),
    cachedGetContractEvents: async (_chainId: number, params: { address: string; eventName: string }) =>
        m.logs.filter((l) => l.address === params.address.toLowerCase() && l.eventName === params.eventName).flatMap((l) => l.rows),
    cachedGetLogs: async (_chainId: number, params: { address: string; eventName: string }) =>
        m.logs.filter((l) => l.address === params.address.toLowerCase() && l.eventName === params.eventName).flatMap((l) => l.rows),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: { core: m.CORE, batchVerifier: "" },
        coordinator: () => m.COORDINATOR,
        batchVerifier: () => null,
    }));
vi.mock("@/lib/data/runtimeServicesContext", () => ({
    useRuntimeServices: () => ({
        evidenceTransport: {
            pinBlob: async (blob: Blob) => { m.blobs.push(blob); return "cid"; },
            unpin: async () => undefined,
        },
    }),
}));
vi.mock("@/hooks/useProcessAgreements", () => ({ useAgreementsOfOrders: () => m.agreements }));
vi.mock("@/lib/registries/membersRegistryIndexer", () => ({ getAllMemberRegistered: async () => [], getActiveMembers: async () => [] }));
vi.mock("@/lib/core/witnessContent", () => ({
    heldWitnessReader: () => (place: { contentRef: string }) => m.byRef.get(place.contentRef.toLowerCase()) ?? null,
}));
vi.mock("@/lib/data/audit/pdfBundle", () => ({ AuditBundlePdf: ({ data }: { data: unknown }) => data }));
vi.mock("@react-pdf/renderer", () => ({
    pdf: (data: unknown) => ({
        toBlob: async () => new Blob([JSON.stringify(data, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))]),
    }),
}));

import { RecoursePanel } from "@/components/runtime/RecoursePanel";

const PROCESS = `0x${"ab".repeat(32)}` as const;
const ORDER = `0x${"0d".repeat(32)}` as const;
const CHECKOUT = `0x${"cd".repeat(32)}` as const;
const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER = "0x00000000000000000000000000000000000000a1" as const;
const BLINDING = { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true };

/** A clause no one has seen: a private witness stage. */
const SPEC = {
    clauseId: "test-private-timeline",
    version: 1,
    title: "Private timeline reading",
    description: "A private reading filed while the process is open.",
    fields: [{ name: "grade", type: "enum", values: ["a", "b"], required: true }],
    stages: { "1": [{ name: "reading", type: "string", required: true, disposition: "private" }, BLINDING] },
    block: { design: { article: "terms" } },
};

const KEPT_READING = "kept-timeline-reading-3";
const RECEIVED_READING = "received-timeline-reading-4";
const KEPT_BLINDING = `0x${"4c".repeat(32)}`;
const RECEIVED_BLINDING = `0x${"5f".repeat(32)}`;

const witness = (reading: string, blinding: string) => {
    const content = encodeAbiParameters([{ type: "string" }, { type: "bytes32" }], [reading, blinding as Hex]);
    return { content, contentRef: keccak256(content) };
};

let clauseKey: Hex;
const refs: string[] = [];

/** A row as the event cache returns it: the log with the arguments its bytes decode to. */
const row = (log: FixtureLog) => ({ ...log, args: log.args ?? decodeEventLog({ abi: CORE_ABI, topics: log.topics as [Hex, ...Hex[]], data: log.data }).args });

beforeAll(async () => {
    const pinned = pinSpec(SPEC);
    clauseKey = pinned.clauseKey;
    setClauseSpecFetcher(async () => pinned.bytes);
    await loadClauseSpec(clauseKey, "mem://private-timeline");

    const kept = witness(KEPT_READING, KEPT_BLINDING);
    const received = witness(RECEIVED_READING, RECEIVED_BLINDING);
    m.byRef.set(kept.contentRef, { content: kept.content, values: { reading: KEPT_READING, blinding: KEPT_BLINDING }, received: false });
    m.byRef.set(received.contentRef, { content: received.content, values: { reading: RECEIVED_READING, blinding: RECEIVED_BLINDING }, received: true });
    refs.push(kept.contentRef, received.contentRef);

    m.logs = [
        { address: m.CORE, eventName: "OrderCommitted", rows: [row(orderCommittedLog({ address: m.CORE, blockNumber: 3n, orderHash: ORDER, processId: PROCESS, buyer: BUYER, seller: SELLER, checkoutHash: CHECKOUT }))] },
        {
            address: m.COORDINATOR, eventName: "Attestation", rows: [
                row(attestationLog({ address: m.COORDINATOR, blockNumber: 4n, orderHash: ORDER, processId: PROCESS, attester: SELLER, clauseId: clauseKey, stage: 1, contentRef: kept.contentRef })),
                row(attestationLog({ address: m.COORDINATOR, blockNumber: 5n, orderHash: ORDER, processId: PROCESS, attester: BUYER, clauseId: clauseKey, stage: 1, contentRef: received.contentRef })),
            ],
        },
    ];
    m.agreements = new Map([[CHECKOUT, { version: "a1", buyer: BUYER, seller: SELLER, clauses: [{ clause: clauseKey, data: { grade: "b" } }] } as Agreement]]);
});

const ORDERS = [{
    orderHash: ORDER, processId: PROCESS, buyer: BUYER, seller: SELLER, checkoutHash: CHECKOUT,
    token: "0x00000000000000000000000000000000000000c1",
    runningTotal: 10n, payment: 10n, state: 0, sellerBond: 20n, buyerBond: 20n, salt: 1n, commitDeadline: 0n,
}] as unknown as Order[];

describe("RecoursePanel pins the chain's own timeline, naming private witnesses by fingerprint only", () => {
    it("the timeline lists the commit and each attestation by its attester and contentRef, and the file holds no private content", async () => {
        render(<RecoursePanel processId={PROCESS} orders={ORDERS} />);
        fireEvent.click(await screen.findByTestId("dispute-evidence-prepare"));
        await waitFor(() => expect(m.blobs).toHaveLength(1), { timeout: 5000 });
        const text = await m.blobs[0].text();
        const data = JSON.parse(text) as { timeline: { processId: string; events: Array<{ eventName: string; orderHash: string; details: Record<string, string> }> } | null; missing: Array<{ part: string }> };

        expect(data.missing.map((p) => p.part)).not.toContain("Process timeline");
        expect(data.missing.map((p) => p.part).join("\n")).not.toContain("Attestations of order");
        expect(data.timeline?.processId).toBe(PROCESS);
        const events = data.timeline!.events;
        expect(events.filter((e) => e.eventName === "OrderCommitted").map((e) => e.orderHash)).toEqual([ORDER]);
        const filed = events.filter((e) => e.eventName === "Attestation")
            .map((e) => [e.details.attester.toLowerCase(), e.details.contentRef.toLowerCase(), e.details.stage]);
        expect(filed).toEqual([[SELLER, refs[0].toLowerCase(), "1"], [BUYER, refs[1].toLowerCase(), "1"]]);

        for (const secret of [KEPT_READING, RECEIVED_READING, KEPT_BLINDING, RECEIVED_BLINDING]) {
            expect(text.toLowerCase()).not.toContain(secret.toLowerCase().replace(/^0x/, ""));
        }
        for (const { content } of m.byRef.values()) {
            expect(text.toLowerCase()).not.toContain(content.toLowerCase().replace(/^0x/, ""));
        }
    });
});
