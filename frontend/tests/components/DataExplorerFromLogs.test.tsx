/**
 * `/data/explore` over a corpus that is not empty and not hand-built: the
 * page's rows come from encoded Core logs, read by the real indexer and the
 * real hook (`useGraphCorpus`), and rendered by the real `DataExplorer`.
 *
 * Proves: a committed and resolved order of one process is a process row on
 * the market layer, with its id and its link into `/audit/view`, and no log is
 * no row. The other layers' row builders are read over the real hook in
 * `tests/lib/graphCorpusBatchPath.test.tsx`; their rendering is not proved here.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { orderCommittedLog, orderResolvedLog, processResolvedLog, word, type FixtureLog } from "../lib/__fixtures__/coreLogs";

const { cachedGetLogsMock, CORE, VERIFIER, CLIENT, NO_ASSEMBLIES, SPECS, nav } = vi.hoisted(() => ({
    cachedGetLogsMock: vi.fn(),
    CORE: "0x1111111111111111111111111111111111111111",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    CLIENT: { chain: { id: 31337 }, readContract: async () => { throw new Error("no token"); } },
    NO_ASSEMBLIES: { read: { status: "present" as const, value: [] }, refetch: () => undefined },
    SPECS: { version: 0, loaded: true },
    nav: { searchParams: "view=market" },
}));

vi.mock("next/navigation", () => ({
    usePathname: () => "/data/explore",
    useRouter: () => ({ replace: () => undefined, push: () => undefined }),
    useSearchParams: () => new URLSearchParams(nav.searchParams),
}));
vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(() => CLIENT),
    scanClient: () => CLIENT,
    cachedGetLogs: (...args: unknown[]) => cachedGetLogsMock(...args),
    cachedGetReceiptLogs: vi.fn(),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER } }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => SPECS }));
vi.mock("@/lib/registries/assemblyChoices", () => ({ useAssemblyChoices: () => NO_ASSEMBLIES }));
vi.mock("@/lib/core/attestationIndexer", () => ({ getAllAttestationRecords: async () => [] }));
vi.mock("@/lib/composability/contracts", () => ({ getWitnessSwapAndCommitCoordinator: () => null }));
vi.mock("@/lib/data/analystEndpoint", () => ({
    getAnalystUrl: () => null,
    readAnalystStatus: async () => null,
    askAnalyst: async () => ({ state: "no-prompt", reason: "unused" }),
}));

import { DataExplorer } from "@/components/data/DataExplorer";

const PROCESS = word(0xba7c);
const ORDER = word(0x0bd1);
const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER = "0x00000000000000000000000000000000000000a1" as const;
const PAYMENT = 7n;

const committed = orderCommittedLog({ address: CORE, blockNumber: 4n, orderHash: ORDER, processId: PROCESS, buyer: BUYER, seller: SELLER, payment: PAYMENT });
const resolved = orderResolvedLog({ address: CORE, blockNumber: 9n, orderHash: ORDER, processId: PROCESS, sellerPayout: 3n * PAYMENT, buyerPayout: PAYMENT });
const processClosed = processResolvedLog({ address: CORE, blockNumber: 9n, processId: PROCESS, buyer: BUYER });

function coreEmits(logs: Record<string, FixtureLog[]>) {
    cachedGetLogsMock.mockImplementation(async (_id: number, opts: { address: string; eventName: string }) =>
        opts.address === CORE ? (logs[opts.eventName] ?? []) : [],
    );
}

describe("DataExplorer over the Core's own logs", () => {
    beforeEach(() => {
        cachedGetLogsMock.mockReset();
        coreEmits({ OrderCommitted: [committed], OrderResolved: [resolved], ProcessResolved: [processClosed] });
    });

    it("market layer: the process is a row with its id and its link into the audit page", async () => {
        nav.searchParams = "view=market";
        render(<DataExplorer />);
        const row = await screen.findByTestId(`process-row-${PROCESS.toLowerCase()}`, undefined, { timeout: 10_000 });
        expect(row.textContent).toContain(PROCESS.slice(0, 10));
        expect(screen.getByTestId(`process-audit-link-${PROCESS.toLowerCase()}`)).toHaveAttribute("href", `/audit/view?process=${PROCESS}`);
    });

    it("with no log, the market layer lists no process row", async () => {
        coreEmits({});
        nav.searchParams = "view=market";
        const { container } = render(<DataExplorer />);
        await screen.findByRole("tabpanel", undefined, { timeout: 10_000 });
        expect(container.querySelector('[data-testid^="process-row-"]')).toBeNull();
    });
});
