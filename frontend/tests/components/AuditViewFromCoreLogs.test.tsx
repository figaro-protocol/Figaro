/**
 * /audit/view over the Core's own logs.
 *
 * The join under test: the Core's `OrderCommitted`, `OrderResolved` and
 * `ProcessResolved` logs → the real `useProcessOrders` (the SDK's event fold)
 * → the real `ProcessFinancialsView` and the real `ProcessClauseEvidence`;
 * and each order's `checkoutHash` → the real `useProcessAgreementReads` →
 * the committed fields the clause evidence shows. Neither hook is doubled.
 * The stand-ins are the node's log read and the agreement's transport.
 *
 * What differs on a network differs here: the process has two orders with two
 * sellers, the second order's running total (500) is not its payment (200),
 * each order signs its own agreement with its own value, and the same logs
 * carry an order of another process.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { buildOrderAgreement, type Agreement, type Hex } from "@figaro-protocol/sdk";
import { orderCommittedLog, orderResolvedLog, processResolvedLog, word, type FixtureLog } from "../lib/__fixtures__/coreLogs";

const { net, CORE, CLIENT } = vi.hoisted(() => ({
    net: {
        /** The Core's logs, by event name. */
        logs: {} as Record<string, unknown[]>,
        /** The agreements a party can fetch, by checkoutHash. */
        agreements: new Map<string, unknown>(),
    },
    CORE: "0x1111111111111111111111111111111111111111",
    CLIENT: { chain: { id: 31337 } },
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => CLIENT }, {
    useWatchContractEvent: () => undefined,
}));
vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    cachedGetLogs: async (_chainId: number, opts: { address: string; eventName: string }) =>
        (opts.address.toLowerCase() === CORE ? (net.logs[opts.eventName] ?? []) : []),
    cachedGetReceiptLogs: vi.fn(),
    // No new head arrives: the order watcher scans once, at mount.
    watchScanHead: () => () => undefined,
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: { core: CORE, batchVerifier: "" }, batchVerifier: () => null, coordinator: () => "0x3333333333333333333333333333333333333333",
    }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
vi.mock("@/lib/core/agreementFetch", () => ({
    fetchAgreement: async (hash: string) => (net.agreements.has(hash) ? { status: "present", value: net.agreements.get(hash) } : { status: "absent" }),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true, errors: [] }) }));
vi.mock("@/lib/data/audit/signatureVerdicts", () => ({
    verifyOrderCommitSignatures: async () => ({ buyer: "valid", seller: "valid", transactionHash: null, batch: null }),
}));
vi.mock("@/lib/core/witnessContent", () => ({ fetchWitnessContent: async () => null, resolveHeldWitnessContent: async () => null, heldWitnessReader: () => () => null, readHeldAgreement: (_holder: unknown, agreement: unknown) => agreement }));
vi.mock("@/lib/core/useWitnessHolder", () => ({ useWitnessHolder: () => null }));
vi.mock("@/components/runtime/WitnessPinErasure", () => ({ WitnessPinErasure: () => null }));
vi.mock("@/components/runtime/CredentialVerifyButton", () => ({ CredentialVerifyButton: () => null }));
vi.mock("@/components/runtime/DownloadAuditBundleButton", () => ({ DownloadAuditBundleButton: () => null }));

import { ProcessClauseEvidence } from "@/app/(app)/audit/_components/ProcessClauseEvidence";
import { ProcessFinancialsView } from "@/app/(app)/audit/_components/ProcessFinancialsView";
import { loadClauseSpec, setClauseSpecFetcher, specSource } from "@/lib/shared/clauseSpecSource";
import { pinSpec } from "../lib/primeClauseSpecs";

const PROCESS = word(0xba7c);
const OTHER_PROCESS = word(0xba7d);
const ORDER_1 = word(0x0bd1);
const ORDER_2 = word(0x0bd2);
const OTHER_ORDER = word(0x0bd9);
const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER_1 = "0x00000000000000000000000000000000000000a1" as const;
const SELLER_2 = "0x00000000000000000000000000000000000000a2" as const;

const spec = pinSpec({
    clauseId: "figaro-test-audit-from-logs",
    version: 1,
    title: "Audit from logs",
    description: "A made-up clause with one committed field.",
    fields: [{ name: "term", type: "string", required: true }],
    stages: {},
});

let agreement1: { agreement: Agreement; checkoutHash: Hex };
let agreement2: { agreement: Agreement; checkoutHash: Hex };

beforeAll(async () => {
    setClauseSpecFetcher(async () => spec.bytes);
    await loadClauseSpec(spec.clauseKey, "mem://spec");
    agreement1 = buildOrderAgreement(BUYER, SELLER_1, { [spec.clauseKey]: { term: "first order's term" } }, specSource());
    agreement2 = buildOrderAgreement(BUYER, SELLER_2, { [spec.clauseKey]: { term: "second order's term" } }, specSource());
});

/** The Core's commits: the process's two orders and one order of another process. */
function committed(): FixtureLog[] {
    return [
        orderCommittedLog({ address: CORE, blockNumber: 4n, orderHash: ORDER_1, processId: PROCESS, buyer: BUYER, seller: SELLER_1, payment: 300n, checkoutHash: agreement1.checkoutHash }),
        orderCommittedLog({ address: CORE, blockNumber: 5n, orderHash: ORDER_2, processId: PROCESS, buyer: BUYER, seller: SELLER_2, payment: 200n, runningTotal: 500n, checkoutHash: agreement2.checkoutHash }),
        orderCommittedLog({ address: CORE, blockNumber: 6n, orderHash: OTHER_ORDER, processId: OTHER_PROCESS, buyer: BUYER, seller: SELLER_1, payment: 7n, checkoutHash: word(0xdead) }),
    ];
}

/** The figure a statement shows beside `label`. */
function shownEntry(statement: HTMLElement, label: string): string | undefined {
    const row = within(statement).getAllByText(label, { exact: true })[0]?.parentElement;
    return row?.querySelectorAll("span")[1]?.textContent ?? undefined;
}

/** The cash-flow row of `kind` for one order. */
function shownLine(statement: HTMLElement, kind: string, orderHash: string): string | undefined {
    const row = Array.from(statement.querySelectorAll("tbody tr")).find((tr) => {
        const cells = tr.querySelectorAll("td");
        return cells[0]?.textContent === kind && cells[1]?.textContent === orderHash;
    });
    return row?.querySelectorAll("td")[3]?.textContent ?? undefined;
}

describe("/audit/view reads its orders from the Core's logs", () => {
    beforeEach(() => {
        cleanup();
        // The agreement store is one per page load; each case is a fresh load.
        delete (window as unknown as { __FIGARO_AGREEMENT_STORES__?: unknown }).__FIGARO_AGREEMENT_STORES__;
        net.logs = { OrderCommitted: committed() };
        net.agreements.clear();
        net.agreements.set(agreement1.checkoutHash, agreement1.agreement);
        net.agreements.set(agreement2.checkoutHash, agreement2.agreement);
    });

    it("the statements of an open process: each bond from the committed figures, the other process's order left out", async () => {
        render(<ProcessFinancialsView processId={PROCESS} />);
        const consolidated = await screen.findByTestId("document-financial-statements-process");
        // Twice each running total (300, 500) and twice each payment (300, 200).
        expect(shownEntry(consolidated, "Sellers' claims (Σ2G)")).toBe("1600");
        expect(shownEntry(consolidated, "Buyer's claim (Σ2P)")).toBe("1000");
        expect(shownEntry(consolidated, "Balance held (Σ2P + Σ2G)")).toBe("2600");
        expect(shownLine(consolidated, "commit-seller-deposit", ORDER_2)).toBe("1000");
        expect(shownLine(consolidated, "commit-buyer-deposit", ORDER_2)).toBe("400");
        expect(shownLine(consolidated, "resolve-seller-payout", ORDER_2)).toBeUndefined();
        expect(consolidated.textContent).not.toContain(OTHER_ORDER);
    });

    it("the statements of a resolved process: each order's payout and refund", async () => {
        net.logs.OrderResolved = [
            orderResolvedLog({ address: CORE, blockNumber: 9n, orderHash: ORDER_1, processId: PROCESS, sellerPayout: 900n, buyerPayout: 300n }),
            orderResolvedLog({ address: CORE, blockNumber: 9n, orderHash: ORDER_2, processId: PROCESS, sellerPayout: 1200n, buyerPayout: 200n }),
        ];
        net.logs.ProcessResolved = [processResolvedLog({ address: CORE, blockNumber: 9n, processId: PROCESS, buyer: BUYER })];
        render(<ProcessFinancialsView processId={PROCESS} />);
        const consolidated = await screen.findByTestId("document-financial-statements-process");
        // The second seller: its bond of 1000 back and its payment of 200.
        expect(shownLine(consolidated, "resolve-seller-payout", ORDER_2)).toBe("1200");
        expect(shownLine(consolidated, "resolve-buyer-refund", ORDER_2)).toBe("200");
        expect(shownLine(consolidated, "resolve-seller-payout", ORDER_1)).toBe("900");
    });

    it("the clause evidence shows each order the field its own agreement signed", async () => {
        render(<ProcessClauseEvidence processId={PROCESS} />);
        const first = await screen.findByTestId(`audit-order-${ORDER_1}`);
        const second = await screen.findByTestId(`audit-order-${ORDER_2}`);
        expect((await within(first).findByTestId(`audit-field-${spec.clauseKey}-term`)).textContent).toContain("first order's term");
        expect((await within(second).findByTestId(`audit-field-${spec.clauseKey}-term`)).textContent).toContain("second order's term");
        expect(screen.queryByTestId(`audit-order-${OTHER_ORDER}`)).toBeNull();
    });

    it("an order whose agreement no one serves is named as missing, shows no field, and the other order keeps its own", async () => {
        net.agreements.delete(agreement2.checkoutHash);
        render(<ProcessClauseEvidence processId={PROCESS} />);
        const first = await screen.findByTestId(`audit-order-${ORDER_1}`);
        expect((await within(first).findByTestId(`audit-field-${spec.clauseKey}-term`)).textContent).toContain("first order's term");
        const missing = await screen.findByTestId("audit-missing-parts");
        await waitFor(() => expect(missing.textContent).toContain(ORDER_2));
        expect(missing.textContent).not.toContain(ORDER_1);
        expect(screen.queryByTestId(`audit-order-${ORDER_2}`)).toBeNull();
        expect(document.body.textContent).not.toContain("second order's term");
    });
});
