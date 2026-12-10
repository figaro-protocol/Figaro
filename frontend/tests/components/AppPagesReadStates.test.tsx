/**
 * The app's pages over a network read that fails, resolves empty, or is still
 * in flight (docs/OPEN_WORLD.md § 1 "No fallbacks — absence is the
 * representation"). One table, one row per page; each row renders the route's
 * page file (`page.tsx`), or the page's view where the page reads search
 * parameters a wrapper supplies, with its read mocked at the hook the page
 * calls, in three states:
 *
 * - failed: the read's place holds the one line that says the network could
 *   not be read, where the page has one, and nothing else. No empty-state
 *   sentence (the chain was not read, so nothing is known to be absent), no
 *   loading line, no figure, no name, no badge, and no other error text.
 * - resolved empty: the page may say that the chain answered with nothing;
 *   it shows no loading line and no error text.
 * - in flight: the loading line, and nothing else for the read's place.
 *
 * A fourth state, for the rows that carry a `present` fixture: no wallet is
 * connected and the read answers with content. The content shows, and no
 * prompt to connect stands in for it (docs/FRONTEND.md § "Wallet-provider
 * scope per route": the wallet signs, it is never a login).
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ProcessTimeline } from "@/lib/data/audit/processTimeline";
import { FAILED, PENDING, present, type NetworkRead } from "@/lib/shared/networkRead";

const WALLET = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;
const PROCESS = `0x${"5e".repeat(32)}` as const;

type ReadCase = "failed" | "empty" | "pending";

const m = vi.hoisted(() => ({
    /** Whether a wallet is connected; the three read states run connected. */
    connected: true,
    params: new URLSearchParams(),
    client: { chain: { id: 31337 } },
    agreements: new Map(),
    // Set per case in beforeEach; one object per case, as the hooks keep theirs.
    workspaceRead: undefined as unknown,
    listingsRead: undefined as unknown,
    rewardsRead: undefined as unknown,
    balanceRead: undefined as unknown,
    decimals: undefined as number | undefined,
    ordersRead: undefined as unknown,
    timeline: (async () => undefined) as () => Promise<unknown>,
    corpusRead: undefined as unknown,
}));

vi.mock("wagmi", () => ({
    useAccount: () => (m.connected
        ? { address: WALLET, isConnected: true, status: "connected" }
        : { address: undefined, isConnected: false, status: "disconnected" as const }),
    useChainId: () => 31337,
    usePublicClient: () => m.client,
    useReadContract: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("next/navigation", () => ({
    useSearchParams: () => m.params,
    useRouter: () => ({ push: () => undefined, replace: () => undefined }),
    usePathname: () => "/",
}));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/shared/viewedWallet", () => ({ useViewedWallet: (connected: unknown) => connected }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true }) }));

// /orders/view
vi.mock("@/hooks/useSemanticProcessWorkspace", () => ({
    useSemanticProcessWorkspace: () => {
        const processModelRead = m.workspaceRead as NetworkRead<unknown>;
        return {
            processModelRead,
            processModel: processModelRead.status === "present" ? processModelRead.value : null,
            runtimeCapabilities: [],
            executableCapabilityIds: new Set(),
            executingCapabilityId: null,
            executeCapability: async () => undefined,
            actionError: null,
        };
    },
}));
vi.mock("@/hooks/useProcessResolveCapacity", () => ({ default: () => null }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: m.listingsRead }) }));

// /rewards
vi.mock("@/lib/rewards/useRpgfRewards", () => ({
    useRpgfRewards: () => ({ available: true, account: WALLET, read: m.rewardsRead, claim: async () => undefined, refresh: () => undefined }),
}));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(() => m.decimals));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: m.balanceRead, refetch: () => undefined }) }));

// /audit and /audit/view
vi.mock("@/hooks/useProcessOrders", () => ({
    useProcessOrders: () => m.ordersRead,
    useWalletOrders: () => m.ordersRead,
}));
vi.mock("@/hooks/useProcessAgreements", () => ({ useProcessAgreements: () => m.agreements, useAgreementsOfOrders: () => m.agreements, useProcessAgreementReads: () => new Map() }));

// /evidence-display
vi.mock("@/lib/data/audit/processTimeline", () => ({ buildProcessTimeline: () => m.timeline() }));

// /data/explore: the graph corpus is the page's one network read; no analyst
// endpoint is configured, so the prompt box reads nothing.
vi.mock("@/lib/data/graphCorpus", () => ({ useGraphCorpus: () => m.corpusRead }));
vi.mock("@/lib/data/analystEndpoint", () => ({ getAnalystUrl: () => null, readAnalystStatus: async () => null, askAnalyst: async () => null }));

import { OrderTimelineView } from "@/app/(app)/orders/_components/OrderTimelineView";
import RewardsPage from "@/app/(app)/rewards/page";
import AuditPage from "@/app/(app)/audit/page";
import DataExplorePage from "@/app/(app)/data/explore/page";
import { ProcessAuditClient } from "@/app/(app)/audit/view/ProcessAuditClient";
import EvidenceDisplayPage from "@/app/(app)/evidence-display/page";
import type { GraphCorpus } from "@/lib/data/graphCorpus";
import { projectProcessGraph, projectResolutionGraph } from "@figaro-protocol/sdk/derive";
import { OrderState, type Order as SdkOrder } from "@figaro-protocol/sdk";
import { orderFromSdk } from "@/lib/core/store";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";

/** Words a page may not show in a read's place when the read failed or came back empty. */
const ERROR_TEXT = /\bfail(s|ed|ure)?\b|\berror\b|could ?n[o']t|unavailable|unable|unreachable/i;
/** The one line a page shows in the place of a failed read (`NetworkReadFailedNotice`). */
const NOTICE = /The network could not be read for [^.]*, so nothing is shown here\./;
const stripNotice = (text: string) => text.replace(new RegExp(NOTICE.source, "g"), "");

const EMPTY_TIMELINE: ProcessTimeline = {
    processId: PROCESS,
    chainId: 31337,
    coreAddress: "0x0000000000000000000000000000000000000c0e",
    coordinatorAddress: null,
    batchVerifierAddress: null,
    scannedFromBlock: 0n,
    generatedAt: "2000-01-01T00:00:00.000Z",
    events: [],
    participants: [],
    summary: { orderCount: 0, resolvedCount: 0, totalPayment: "0", totalSellerPayout: "0", totalBuyerPayout: "0" },
} as unknown as ProcessTimeline;

/** The network's own answer that nothing was committed, attested or resolved:
 *  the graphs the SDK projects from no events. */
const NO_EVENTS = { orderCommitted: [], orderResolved: [], processResolved: [] };
const EMPTY_CORPUS = {
    chainId: 31337,
    process: projectProcessGraph(NO_EVENTS),
    resolution: projectResolutionGraph(NO_EVENTS),
    overlays: [],
    valueFlow: { boundary: "composition-derived", nodes: [], edges: [] },
    market: { boundary: "protocol-derived", groups: new Map(), unattributedProcessCount: 0 },
    substance: { attempted: 0, recovered: 0, total: 0 },
    tokenMeta: new Map(),
    fundingUnread: { receipts: 0, transactions: 0 },
    assemblyNames: new Map(),
    attributionByProcess: new Map(),
    contestedProcesses: new Set(),
} as unknown as GraphCorpus;

function setReads(c: ReadCase) {
    const read = <T,>(value: T): NetworkRead<T> => (c === "failed" ? FAILED : c === "pending" ? PENDING : present(value));
    m.workspaceRead = read(null);
    m.listingsRead = read([]);
    m.rewardsRead = read({ periods: [], memberLive: null, genesis: 1_900_000_000n, minter: { reserve: 1n, divisor: 32n, released: 0n, finalizedThrough: 0 }, seller: null });
    m.balanceRead = read(0n);
    m.decimals = c === "empty" ? 18 : undefined;
    m.ordersRead = read([]);
    m.corpusRead = read(EMPTY_CORPUS);
    m.timeline = c === "failed"
        ? async () => { throw new Error("fetch failed: RPC unreachable"); }
        : c === "pending"
            ? () => new Promise(() => undefined)
            : async () => EMPTY_TIMELINE;
}

/** Let the page's effects run and its read's promise resolve. */
async function flush() {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

interface PageRow {
    route: string;
    view: () => React.ReactElement;
    /** Search parameters the route's page reads. */
    params?: Record<string, string>;
    /** Steps a reader takes before the read's place shows (a tab, a typed value). */
    open?: () => void;
    /** What the page says once the chain has answered with nothing. */
    emptyState: RegExp;
    /** The page's line for a read in flight, or null when the page shows none. */
    loading: RegExp | null;
    /** When the view is the read's whole place, a failed read leaves it with no text but the line that says so. */
    viewIsThePlace: boolean;
    /** The test id of the line that says the network could not be read, or null where the page shows none. */
    failedNotice: string | null;
    /** The page's own frame, which stands whatever the read: proof the page rendered. */
    frame?: string;
    /** Elements that carry a figure, a name or a badge from the read. */
    readTestIds: string[];
    /** The read answering with content, and what of it the page shows with no wallet connected. */
    present?: { set: () => void; shows: RegExp[] };
}

/** One committed order of PROCESS, as the event fold builds it: payment 7, running total 7. */
const ORDER = orderFromSdk({
    orderHash: `0x${"0d".repeat(32)}`, processId: PROCESS, buyer: "0x00000000000000000000000000000000000000b1",
    seller: "0x00000000000000000000000000000000000000a1", token: "0x00000000000000000000000000000000000000c1",
    payment: 7n, runningTotal: 7n, checkoutHash: `0x${"cd".repeat(32)}`, salt: 1n, commitDeadline: 2_000_000_000n,
    state: OrderState.Active, blockNumber: 4,
} as unknown as SdkOrder);

/** The timeline of PROCESS with that order's commit on it. */
const ONE_EVENT_TIMELINE = {
    ...EMPTY_TIMELINE,
    events: [{
        label: "Order Committed", blockNumber: 4n, timestamp: 946_684_800, iso: "2000-01-01T00:00:00.000Z",
        txHash: `0x${"7a".repeat(32)}`, orderHash: ORDER.orderHash, eventName: "OrderCommitted", universe: "direct",
        details: { payment: "7" },
    }],
    summary: { ...EMPTY_TIMELINE.summary, orderCount: 1, totalPayment: "7" },
} as unknown as ProcessTimeline;

const PAGES: PageRow[] = [
    {
        route: "/orders/view",
        view: () => <OrderTimelineView processId={PROCESS} />,
        emptyState: /No order is committed under process/,
        loading: /Loading/,
        viewIsThePlace: true,
        failedNotice: "order-timeline-read-failed",
        readTestIds: ["order-status-pill", "order-process-capacity", "order-modality", "order-timeline"],
    },
    {
        route: "/rewards",
        view: () => <RewardsPage />,
        emptyState: /No reward period is open yet/,
        loading: /Reading periods and your accrual/,
        viewIsThePlace: false,
        failedNotice: "rewards-read-failed",
        frame: "rewards-page",
        readTestIds: ["florin-balance", "rewards-no-periods", "rewards-loading", "rewards-error"],
    },
    {
        route: "/audit/view",
        view: () => <ProcessAuditClient />,
        params: { process: PROCESS },
        emptyState: /No orders found for this process/,
        loading: /Loading/,
        viewIsThePlace: false,
        failedNotice: "financials-read-failed",
        frame: "audit-page",
        readTestIds: ["financials-view", "audit-clause-evidence", "audit-dispute-section"],
        present: {
            set: () => { m.ordersRead = present([ORDER]); },
            // The process's statements: the seller's bond, twice the running total, held for the open order.
            shows: [/Financial statements/, /Sellers' claims \(Σ2G\)14/, new RegExp(ORDER.seller)],
        },
    },
    {
        route: "/audit (hash search)",
        view: () => <AuditPage />,
        open: () => {
            fireEvent.click(screen.getByTestId("verify-mode-search"));
            fireEvent.change(screen.getByTestId("verify-search-input"), { target: { value: PROCESS } });
        },
        emptyState: /No match in locally-loaded orders/,
        // The search shows no loading line: in flight, it shows nothing.
        loading: null,
        viewIsThePlace: false,
        failedNotice: null,
        frame: "audit-generic-page",
        readTestIds: ["verify-search-results"],
    },
    {
        route: "/evidence-display",
        view: () => <EvidenceDisplayPage />,
        params: { processId: PROCESS, arbitrableJsonRpcUrl: "http://localhost:8545" },
        emptyState: /No lifecycle events found for this process/,
        loading: /Loading process timeline/,
        viewIsThePlace: true,
        failedNotice: "evidence-read-failed",
        readTestIds: [],
        present: {
            set: () => { m.timeline = async () => ONE_EVENT_TIMELINE; },
            shows: [/Order Committed/, /Block 4/, /payment7/],
        },
    },
    // /data/explore, one row per layer: each layer is the corpus read's place.
    ...([
        ["market", /0 markets attributed[\s\S]*No attributed market on the network this site reads/, ["market-count", "market-empty"]],
        ["overlays", /0 overlays in this corpus[\s\S]*No attestation has been recorded on the network this site reads/, ["overlay-count", "overlay-empty"]],
        ["value-flow", /Nothing has resolved on the network this site reads[\s\S]*No commit receipt this site read carries a swap leg/, ["denomination-empty", "venue-posture"]],
        ["trade", /0 processes · 0 order chains · 0 attestations/, []],
    ] as const).map(([view, emptyState, ids]): PageRow => ({
        route: `/data/explore (${view})`,
        view: () => <DataExplorePage />,
        params: { view },
        frame: "data-explore-page",
        emptyState,
        loading: /Reading the data and projecting the graphs/,
        viewIsThePlace: false,
        failedNotice: "corpus-read-failed",
        readTestIds: ["corpus-line", "corpus-loading", ...ids],
    })),
];

async function renderPage(row: PageRow) {
    m.params = new URLSearchParams(row.params ?? {});
    const utils = render(row.view());
    await flush();
    row.open?.();
    await flush();
    if (row.frame) expect(screen.getByTestId(row.frame)).toBeTruthy();
    return utils;
}

describe("app pages: a failed read says so and shows no entry; an empty read leaves its place empty", () => {
    beforeEach(() => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it.each(PAGES.map((p) => [p.route, p] as const))("%s — the read fails: the line that says so, nothing for the read, no other error text", async (_route, row) => {
        setReads("failed");
        const { container } = await renderPage(row);
        const text = container.textContent ?? "";
        // A page with no line of its own for a failed read shows nothing for it.
        const said = row.failedNotice === null ? null : screen.getByTestId(row.failedNotice).textContent ?? "";
        expect(said === null || NOTICE.test(said)).toBe(true);
        expect(text).not.toMatch(row.emptyState);
        expect(stripNotice(text)).not.toMatch(ERROR_TEXT);
        for (const id of row.readTestIds) expect(screen.queryByTestId(id)).toBeNull();
    });

    it.each(PAGES.map((p) => [p.route, p] as const))("%s — the read resolves empty or is in flight: no line that says the read failed", async (_route, row) => {
        for (const c of ["empty", "pending"] as const) {
            setReads(c);
            const { container, unmount } = await renderPage(row);
            expect(container.textContent ?? "").not.toMatch(NOTICE);
            unmount();
        }
    });

    // The pages whose view is the read's whole place, and the pages that show
    // a line while the read is in flight, each get the cases only they have.
    const PLACE = PAGES.filter((p) => p.viewIsThePlace).map((p) => [p.route, p] as const);
    const LOADING = PAGES.filter((p) => p.loading !== null).map((p) => [p.route, p.loading as RegExp, p] as const);

    it.each(PLACE)("%s — the read fails, and the view is its whole place: the page holds the one line and nothing else", async (_route, row) => {
        setReads("failed");
        const { container } = await renderPage(row);
        expect(stripNotice(container.textContent ?? "")).toBe("");
        expect(container.textContent ?? "").toMatch(NOTICE);
    });

    it.each(LOADING)("%s — the read fails: no loading line", async (_route, loading, row) => {
        setReads("failed");
        const { container } = await renderPage(row);
        expect(container.textContent ?? "").not.toMatch(loading);
    });

    it.each(LOADING)("%s — the read resolves empty: no loading line", async (_route, loading, row) => {
        setReads("empty");
        const { container } = await renderPage(row);
        expect(container.textContent ?? "").not.toMatch(loading);
    });

    it.each(LOADING)("%s — the read is in flight: the loading line shows", async (_route, loading, row) => {
        setReads("pending");
        const { container } = await renderPage(row);
        expect(container.textContent ?? "").toMatch(loading);
    });

    it.each(PAGES.map((p) => [p.route, p] as const))("%s — the read resolves empty: absence, no error text", async (_route, row) => {
        setReads("empty");
        const { container } = await renderPage(row);
        const text = container.textContent ?? "";
        expect(text).toMatch(row.emptyState);
        expect(text).not.toMatch(ERROR_TEXT);
    });

    it.each(PAGES.map((p) => [p.route, p] as const))("%s — the read is in flight: no empty state", async (_route, row) => {
        setReads("pending");
        const { container } = await renderPage(row);
        const text = container.textContent ?? "";
        expect(text).not.toMatch(row.emptyState);
        expect(text).not.toMatch(ERROR_TEXT);
        for (const id of row.readTestIds.filter((id) => !/loading/.test(id))) expect(screen.queryByTestId(id)).toBeNull();
    });

    const PRESENT = PAGES.filter((p) => p.present).map((p) => [p.route, p] as const);
    it.each(PRESENT)("%s — no wallet, the read present: its content shows, and no prompt to connect stands in for it", async (_route, row) => {
        setReads("empty");
        row.present!.set();
        m.connected = false;
        try {
            const { container } = await renderPage(row);
            const text = container.textContent ?? "";
            for (const shown of row.present!.shows) expect(text).toMatch(shown);
            expect(text).not.toMatch(CONNECT_PROMPT);
            expect(text).not.toMatch(row.emptyState);
        } finally {
            m.connected = true;
        }
    });
});
