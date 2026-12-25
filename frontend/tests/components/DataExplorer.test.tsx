/**
 * DataExplorer.test.tsx — the two things the surface must never get wrong:
 * a layer, and each row in it, is rendered WITH the truth boundary behind it, and an absence is
 * rendered as an absence (unattributed processes, a fingerprint-only overlay
 * family, no venue reader) rather than as an empty table implying nothing
 * happened.
 *
 * The prompt box is tested here too, because "renders ONLY when an analyst
 * endpoint resolves" is a ruling, not a detail: with no endpoint there is no
 * reader to ask, and the box must not exist at all.
 */
import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { projectProcessGraph, projectResolutionGraph } from "@figaro-protocol/sdk/derive";
import type { GraphCorpus } from "@/lib/data/graphCorpus";
import { emptyCorpus } from "../support/emptyCorpus";

let searchParams = "view=market";
const replaceMock = vi.fn();
vi.mock("next/navigation", () => ({
    usePathname: () => "/data/explore",
    useRouter: () => ({ replace: replaceMock, push: vi.fn() }),
    useSearchParams: () => new URLSearchParams(searchParams),
}));

const corpusMock = vi.fn();
vi.mock("@/lib/data/graphCorpus", () => ({ useGraphCorpus: () => corpusMock() }));

const analystUrlMock = vi.fn();
vi.mock("@/lib/data/analystEndpoint", () => ({
    getAnalystUrl: () => analystUrlMock(),
    readAnalystStatus: async () => statusMock(),
    askAnalyst: async () => askMock(),
}));
const statusMock = vi.fn();
const askMock = vi.fn(() => ({ state: "no-prompt", reason: "unused" }));
// The member's branding as `fetchMemberBranding` resolves it; null by
// default, a wallet with no member profile.
const brandingMock = vi.hoisted(() => ({ value: null as unknown, wallets: [] as unknown[] }));
vi.mock("@/lib/registries/useMemberBranding", () => ({
    useMemberBranding: (wallet: unknown) => { brandingMock.wallets.push(wallet); return { branding: brandingMock.value, isLoading: false, error: null }; },
}));
// The wallet layer's rosette: the members as `useRegisteredCatalogs` answers
// them (none by default, so a wallet has no profile) and the node a balance
// is asked of, which answers every token with the same balance.
const belongingMock = vi.hoisted(() => ({
    catalogs: { read: { status: "present", value: [] } as unknown },
    client: (): unknown => ({ readContract: async () => 5n }),
}));
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => belongingMock.catalogs }));
vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    ...(await import("../support/historyViewMock")).historyViewMock(() => belongingMock.client()),
}));

import { DataExplorer } from "@/components/data/DataExplorer";
import { AnalystPrompt } from "@/components/data/AnalystPrompt";
import { designMarketHref, tokenMarketHref } from "@/lib/data/memberBelonging";
import { FAILED, PENDING } from "@/lib/shared/networkRead";
import { BELONGING_PROFILE, GATED, UNGATED, UNLOADED, belongingCorpus } from "../support/belongingFacts";
import { ERROR_TEXT, flush } from "../support/readStates";
import * as parties from "../support/parties";

const TOKEN = "0x1111111111111111111111111111111111111111";
const KEY = `0x${"a1".repeat(32)}`;

const corpus = (over: Partial<GraphCorpus> = {}) => emptyCorpus({ designByProcess: new Map(), ...over });

/** The labels whose nearest row is `row` itself: a nested row's label is its own. */
function ownLabels(row: HTMLElement): HTMLElement[] {
    return within(row).queryAllByTestId("row-boundary").filter((el) => el.closest("li") === row);
}

function expectOwnLabel(row: HTMLElement, boundary: string, source: RegExp) {
    const labels = ownLabels(row);
    expect(labels).toHaveLength(1);
    expect(labels[0].textContent).toBe(boundary);
    expect(labels[0].parentElement!.querySelector('[data-testid="row-source"]')!.textContent).toMatch(source);
}

const PROCESS = `0x${"ab".repeat(32)}`;
const MARKET = `0x${"cd".repeat(32)}`;
const BUYER = "0x5555555555555555555555555555555555555555";
const SELLER = "0x6666666666666666666666666666666666666666";

/** The one order of `processId`: `BUYER` pays `SELLER` 9, committed in block 12. */
const orderOf = (processId: string) => ({
    orderHash: `0x${"11".repeat(32)}`,
    processId,
    buyer: BUYER,
    seller: SELLER,
    token: TOKEN,
    payment: 9n,
    runningTotal: 9n,
    checkoutHash: `0x${"99".repeat(32)}`,
    salt: 0n,
    commitDeadline: 0n,
    state: 1,
    blockNumber: 12,
});

/** One process as FigaroCore's own reconstruction hands it over. */
const processOf = (processId: string, over: Record<string, unknown> = {}) => ({
    processId,
    rootBuyer: BUYER,
    token: TOKEN,
    runningTotal: 9n,
    resolved: true,
    orders: new Map([["o1", orderOf(processId)]]),
    ...over,
});

beforeEach(() => {
    analystUrlMock.mockReturnValue(null);
    statusMock.mockReturnValue(null);
});

describe("DataExplorer — layers name their truth boundary", () => {
    it("renders the active layer's boundary label from the doc's vocabulary", () => {
        searchParams = "view=market";
        corpusMock.mockReturnValue({ status: "present", value: corpus() });
        render(<DataExplorer />);
        expect(screen.getByTestId("layer-boundary").textContent).toContain("protocol-derived");

        searchParams = "view=value-flow";
        render(<DataExplorer />);
        expect(screen.getAllByTestId("layer-boundary").at(-1)!.textContent).toContain("composition-derived");
    });

    it("on the value-flow layer each row names what backs it: a denomination's figures are the Core's, a corridor is the venue's", () => {
        const OTHER = "0x2222222222222222222222222222222222222222";
        const VENUE = "0x3333333333333333333333333333333333333333";
        searchParams = "view=value-flow";
        corpusMock.mockReturnValue({
            status: "present",
            value: corpus({
                valueFlow: {
                    boundary: "composition-derived",
                    nodes: [
                        { token: TOKEN, processCount: 1, settledOrderCount: 1, settledVolume: 5n, pinned: false },
                        { token: OTHER, processCount: 0, settledOrderCount: 0, settledVolume: 0n, pinned: false },
                    ],
                    edges: [
                        { basis: "protocol-enforced", token: TOKEN, settledOrderCount: 1, settledVolume: 5n },
                        { basis: "composition-derived", venue: VENUE, tokenIn: OTHER, tokenOut: TOKEN, legCount: 1, volumeIn: 7n, volumeOut: 10n },
                    ],
                } as GraphCorpus["valueFlow"],
            }),
        });
        render(<DataExplorer />);
        for (const token of [TOKEN, OTHER]) {
            const row = screen.getByTestId(`denomination-${token}`);
            expect(within(row).getByTestId("row-boundary").textContent).toBe("protocol-enforced");
        }
        const leg = screen.getByTestId(`value-flow-leg-${OTHER}-${TOKEN}`);
        expect(within(leg).getByTestId("row-boundary").textContent).toBe("composition-derived");
        expect(leg.textContent).not.toContain("protocol-enforced");
    });

    it("a failed read says so — no graph, no loading line, never an empty record", () => {
        searchParams = "view=market";
        corpusMock.mockReturnValue({ status: "failed" });
        render(<DataExplorer />);
        expect(screen.getByTestId("corpus-read-failed").textContent)
            .toBe("The network could not be read for the data, so nothing is shown here.");
        expect(screen.queryByTestId("corpus-line")).toBeNull();
        expect(screen.queryByTestId("corpus-loading")).toBeNull();
        expect(screen.queryByTestId("market-empty")).toBeNull();
    });

    it("a read with nothing to read renders nothing for the graphs", () => {
        searchParams = "view=market";
        corpusMock.mockReturnValue({ status: "absent" });
        render(<DataExplorer />);
        expect(screen.queryByTestId("corpus-read-failed")).toBeNull();
        expect(screen.queryByTestId("corpus-loading")).toBeNull();
        expect(screen.queryByTestId("market-empty")).toBeNull();
    });
});

describe("DataExplorer — absence is stated, never fabricated", () => {
    it("counts unattributed processes and says why they are unattributed", () => {
        searchParams = "view=market";
        corpusMock.mockReturnValue({
            status: "present",
            value: corpus({
                // Three processes no attestation names a process design for.
                process: {
                    boundary: "protocol-enforced",
                    processes: new Map(["a1", "a2", "a3"].map((n) => {
                        const processId = `0x${n.repeat(32)}`;
                        return [processId, { processId, rootBuyer: TOKEN, token: TOKEN, runningTotal: 0n, resolved: false, orders: new Map() }];
                    })),
                } as unknown as GraphCorpus["process"],
            }),
        });
        render(<DataExplorer />);
        expect(screen.getByTestId("market-count").textContent).toContain("3 processes unattributed");
        expect(screen.getByTestId("market-unattributed").textContent).toMatch(/party-private/i);
        expect(screen.getByTestId("market-empty").textContent).toMatch(/not absence of trade/i);
    });

    it("an overlay family whose spec never resolved is a ROW carrying its key alone", () => {
        searchParams = "view=overlays";
        corpusMock.mockReturnValue({
            status: "present",
            value: corpus({
                overlays: [
                    {
                        boundary: "protocol-derived",
                        clauseKey: KEY as `0x${string}`,
                        spec: null,
                        provenanceLeaf: false,
                        entries: [
                            {
                                orderHash: `0x${"11".repeat(32)}`,
                                processId: `0x${"22".repeat(32)}`,
                                attester: TOKEN,
                                stage: 0,
                                universe: "direct",
                                blockNumber: 4,
                                contentRef: `0x${"33".repeat(32)}`,
                                decoded: null,
                            },
                        ],
                    },
                ],
            } as Partial<GraphCorpus>),
        });
        render(<DataExplorer />);
        expect(screen.getByTestId("overlay-count").textContent).toContain("1 overlay");
        expect(screen.getByTestId("overlay-unresolved").textContent).toMatch(/never a name or a field it does not/i);
        // The on-chain identity is shown; no invented title.
        expect(screen.getByTestId(`overlay-row-${KEY}`).textContent).toContain(KEY.slice(0, 10));
    });

    it("no leg read says the receipts read carry none, and an unread transaction is counted, never 'no corridors exist'", () => {
        searchParams = "view=value-flow";
        corpusMock.mockReturnValue({ status: "present", value: corpus({ fundingUnread: { receipts: 0, transactions: 2 } }) });
        render(<DataExplorer />);
        const posture = screen.getByTestId("venue-posture").textContent;
        expect(posture).toMatch(/No commit receipt this site read carries a swap leg/);
        expect(posture).toMatch(/In 2 commit transactions a party's other token went to a contract that states no Permit2 and router, so those legs are unread here\./);
        expect(screen.getByTestId("denomination-empty")).toBeInTheDocument();
    });

    it("the wallet layer asks for any address and needs no connected wallet", () => {
        searchParams = "view=wallet";
        corpusMock.mockReturnValue({ status: "present", value: corpus() });
        render(<DataExplorer />);
        expect(screen.getByTestId("wallet-prompt").textContent).toMatch(/no wallet needs to be connected/i);
        expect(screen.getByTestId("wallet-input")).toBeInTheDocument();
    });
});

describe("AnalystPrompt — the box exists only where a reader does", () => {
    it("renders NOTHING when no analyst endpoint resolves", async () => {
        analystUrlMock.mockReturnValue(null);
        const { container } = render(<AnalystPrompt />);
        await Promise.resolve();
        expect(container.innerHTML).toBe("");
    });

    it("renders the box for a configured endpoint, and says so when its host runs no model", async () => {
        analystUrlMock.mockReturnValue("https://analyst.example.com");
        statusMock.mockReturnValue({ prompt: { available: false, reason: "ANTHROPIC_MODEL is unset" } });
        render(<AnalystPrompt />);
        expect(await screen.findByTestId("analyst-prompt")).toBeInTheDocument();
        expect((await screen.findByTestId("analyst-no-prompt")).textContent).toMatch(/ANTHROPIC_MODEL is unset/);
        expect(screen.queryByTestId("analyst-question")).toBeNull();
    });

    it("an answer the edge could not read renders as unreadable, and the card stands", async () => {
        analystUrlMock.mockReturnValue("https://analyst.example.com");
        statusMock.mockReturnValue({ prompt: { available: true } });
        askMock.mockReturnValueOnce({ state: "unreadable", error: "`trace` is not a list" } as never);
        render(<AnalystPrompt />);
        fireEvent.change(await screen.findByTestId("analyst-question"), { target: { value: "what resolved?" } });
        fireEvent.click(screen.getByTestId("analyst-ask"));
        expect((await screen.findByTestId("analyst-unreadable")).textContent).toMatch(/not readable: `trace` is not a list/);
        expect(screen.getByTestId("analyst-prompt")).toBeInTheDocument();
        expect(screen.queryByTestId("analyst-answer")).toBeNull();
    });

    it("a 401 says the endpoint asks for its token and points at where it is stored", async () => {
        analystUrlMock.mockReturnValue("https://analyst.example.com");
        statusMock.mockReturnValue({ prompt: { available: true } });
        askMock.mockReturnValueOnce({ state: "needs-token", tokenSent: false } as never);
        render(<AnalystPrompt />);
        fireEvent.change(await screen.findByTestId("analyst-question"), { target: { value: "what resolved?" } });
        fireEvent.click(screen.getByTestId("analyst-ask"));
        const notice = await screen.findByTestId("analyst-needs-token");
        expect(notice.textContent).toMatch(/This endpoint asks for its token/);
        expect(notice.textContent).toMatch(/No token is stored for it/);
        expect(notice.querySelector("a")?.getAttribute("href")).toBe("/endpoints");
        expect(screen.queryByTestId("analyst-error")).toBeNull();
    });

    it("a refused stored token is told apart from a missing one", async () => {
        analystUrlMock.mockReturnValue("https://analyst.example.com");
        statusMock.mockReturnValue({ prompt: { available: true } });
        askMock.mockReturnValueOnce({ state: "needs-token", tokenSent: true } as never);
        render(<AnalystPrompt />);
        fireEvent.change(await screen.findByTestId("analyst-question"), { target: { value: "q" } });
        fireEvent.click(screen.getByTestId("analyst-ask"));
        expect((await screen.findByTestId("analyst-needs-token")).textContent).toMatch(/The token stored for it was refused/);
    });
});

describe("DataExplorer — a listed process can be carried into the audit view", () => {
    it("the DEFAULT market layer shows each process's id and links it into /audit/view", () => {
        // The default view — no wallet typed, no address known. This is where
        // a reader who has only just arrived actually stands.
        searchParams = "view=market";
        corpusMock.mockReturnValue({
            status: "present",
            value: corpus({
                process: { boundary: "protocol-enforced", processes: new Map([[PROCESS, processOf(PROCESS)]]) },
                attributionByProcess: new Map([[PROCESS.toLowerCase(), MARKET.toLowerCase()]]),
            } as Partial<GraphCorpus>),
        });
        render(<DataExplorer />);

        const link = screen.getByTestId(`process-audit-link-${PROCESS.toLowerCase()}`);
        expect(link).toHaveAttribute("href", `/audit/view?process=${PROCESS}`);
        // The id itself is on the page, not only behind the link's href.
        expect(screen.getByTestId(`process-row-${PROCESS.toLowerCase()}`).textContent).toContain(PROCESS.slice(0, 10));
        expect(screen.getByTestId(`market-processes-${MARKET}`).textContent).toMatch(/most recent first/i);
    });

    describe("a market is drawn by process design, by token, or by both", () => {
        const OTHER_PROCESS = `0x${"ac".repeat(32)}`;
        const OTHER_TOKEN = "0x2222222222222222222222222222222222222222";
        /** PROCESS runs MARKET, whose designer pinned TOKEN, and is resolved;
         *  OTHER_PROCESS names no process design, is in OTHER_TOKEN and is not resolved. */
        const drawn = () => corpus({
            process: {
                boundary: "protocol-enforced",
                processes: new Map([
                    [PROCESS, processOf(PROCESS)],
                    [OTHER_PROCESS, processOf(OTHER_PROCESS, {
                        token: OTHER_TOKEN,
                        resolved: false,
                        orders: new Map([["o1", { ...orderOf(OTHER_PROCESS), token: OTHER_TOKEN, payment: 4n, state: 0, blockNumber: 3 }]]),
                    })],
                ]),
            },
            attributionByProcess: new Map([[PROCESS.toLowerCase(), MARKET.toLowerCase()]]),
            processDesignNames: new Map([[MARKET.toLowerCase(), "Equipment hire"]]),
            pinsByDesign: new Map([[MARKET.toLowerCase(), [TOKEN]]]),
            tokenMeta: new Map([[TOKEN, { symbol: "AAA", decimals: 0 }]]),
        } as unknown as Partial<GraphCorpus>);
        const show = (query: string) => {
            searchParams = query;
            corpusMock.mockReturnValue({ status: "present", value: drawn() });
            render(<DataExplorer />);
        };

        it("by process design: the row states its payments per token, its token gate and who took part; the other process is unattributed", () => {
            show("view=market");
            expect(screen.getByTestId("market-count").textContent).toBe("1 market attributed; 1 process unattributed.");
            const row = screen.getByTestId(`market-row-${MARKET}`);
            expect(within(row).getByTestId(`market-value-${MARKET}-${TOKEN}`).textContent)
                .toBe("9 AAA committed in payments · 9 AAA transferred at resolution · 0 AAA committed and not yet resolved");
            const gate = within(row).getByTestId(`market-token-source-${MARKET}`);
            expect(gate).toHaveAttribute("data-token-source", "gated");
            expect(gate.textContent).toMatch(/^Token-gated: the designer pinned AAA in this process design/);
            expect(within(row).getByTestId(`market-wallets-${MARKET}`).textContent)
                .toMatch(/^2 wallets took part in the orders this page read: 1 as buyer, 1 as seller\./);
            expect(screen.getByTestId("layer-boundary").parentElement!.parentElement!.textContent).toMatch(/this page's own reading/);
        });

        it("by token: every process stands in a market, the token names the designs that gate on it, and the row is the Core's own", () => {
            show("view=market&by=token");
            expect(screen.getByTestId("market-count").textContent).toBe("2 markets, one for each token a process is in.");
            expect(screen.queryByTestId("market-processes-unattributed")).toBeNull();
            // OTHER_TOKEN first: its first commit landed at block 3, TOKEN's at block 12.
            expect(screen.getAllByTestId(/^market-row-/).map((el) => el.getAttribute("data-testid")))
                .toEqual([`market-row-${OTHER_TOKEN}`, `market-row-${TOKEN}`]);
            expect(screen.getByTestId(`market-token-source-${TOKEN}`).textContent)
                .toMatch(/^1 registered process design gates on this token: Equipment hire\./);
            const open = screen.getByTestId(`market-row-${OTHER_TOKEN}`);
            expect(within(open).getByTestId(`market-token-source-${OTHER_TOKEN}`).textContent)
                .toMatch(/^No registered process design gates on this token.*reads no member profile/);
            // No token metadata was read for it: base units against the address, never a guessed symbol.
            expect(within(open).getByTestId(`market-value-${OTHER_TOKEN}-${OTHER_TOKEN}`).textContent)
                .toMatch(/^4 \(base units of .*\) committed in payments · 0 \(.*\) transferred at resolution · 4 \(.*\) committed and not yet resolved$/);
            expectOwnLabel(open, "protocol-enforced", /grouped by the token each commitment carries/);
        });

        it("by process design and token: the key holds both, and the choice is written to the link", () => {
            show("view=market&by=design-token");
            const key = `${MARKET}:${TOKEN}`;
            expect(screen.getByTestId(`market-row-${key}`).textContent).toContain("Equipment hire in AAA");
            expect(screen.getByTestId(`market-processes-${key}`)).toBeInTheDocument();
            replaceMock.mockClear();
            fireEvent.change(screen.getByTestId("market-grouping"), { target: { value: "token" } });
            expect(String(replaceMock.mock.calls.at(-1)?.[0])).toContain("by=token");
            fireEvent.change(screen.getByTestId("market-sort"), { target: { value: "orders" } });
            expect(String(replaceMock.mock.calls.at(-1)?.[0])).toContain("sort=orders");
        });
    });

    it("an UNATTRIBUTED process is openable too — the posture hides no id", () => {
        searchParams = "view=market";
        corpusMock.mockReturnValue({
            status: "present",
            value: corpus({
                process: { boundary: "protocol-enforced", processes: new Map([[PROCESS, processOf(PROCESS)]]) },
                attributionByProcess: new Map(),
            } as Partial<GraphCorpus>),
        });
        render(<DataExplorer />);

        expect(screen.getByTestId("market-processes-unattributed")).toBeInTheDocument();
        expect(screen.getByTestId(`process-audit-link-${PROCESS.toLowerCase()}`)).toHaveAttribute(
            "href",
            `/audit/view?process=${PROCESS}`,
        );
    });

    it("a process linked to a registered process design shows the design's edges between its entries, and names no order", () => {
        searchParams = "view=market";
        corpusMock.mockReturnValue({
            status: "present",
            value: corpus({
                process: { boundary: "protocol-enforced", processes: new Map([[PROCESS, processOf(PROCESS)]]) },
                attributionByProcess: new Map([[PROCESS.toLowerCase(), MARKET.toLowerCase()]]),
                processDesignNames: new Map([[MARKET.toLowerCase(), "Fan-out design"]]),
                designByProcess: new Map([[PROCESS.toLowerCase(), {
                    processDesignHash: MARKET,
                    entries: [{ id: "root", follows: [] }, { id: "left", follows: ["root"] }, { id: "right", follows: ["root"] }],
                }]]),
            } as unknown as Partial<GraphCorpus>),
        });
        render(<DataExplorer />);
        const line = screen.getByTestId(`process-designed-edges-${PROCESS.toLowerCase()}`);
        expect(line.textContent).toContain("“left” follows “root”; “right” follows “root”");
        expect(line.textContent).toMatch(/the design.s edges, not\s+what the parties signed, and no entry is matched to an order/);
        expect(line.textContent).toContain("Fan-out design");
        expect(line.textContent).not.toMatch(/order \d/);
        expect(screen.getByTestId("market-shapes-note").textContent).toMatch(/names no edge between orders/);
    });

    it("a process with no link to a process design carries no design line", () => {
        searchParams = "view=market";
        corpusMock.mockReturnValue({
            status: "present",
            value: corpus({
                process: { boundary: "protocol-enforced", processes: new Map([[PROCESS, processOf(PROCESS)]]) },
            } as unknown as Partial<GraphCorpus>),
        });
        render(<DataExplorer />);
        expect(screen.getByTestId(`process-row-${PROCESS.toLowerCase()}`)).toBeInTheDocument();
        expect(screen.queryByTestId(`process-designed-edges-${PROCESS.toLowerCase()}`)).toBeNull();
    });

    it("an empty record lists no process rows at all — absence, never a fabricated id", () => {
        searchParams = "view=market";
        corpusMock.mockReturnValue({ status: "present", value: corpus() });
        render(<DataExplorer />);
        expect(screen.queryByTestId("market-processes-unattributed")).toBeNull();
        expect(screen.queryByTestId(`process-audit-link-${PROCESS.toLowerCase()}`)).toBeNull();
    });
});

describe("DataExplorer — the layer tabs are a WAI-ARIA tab set with 44px targets", () => {
    beforeEach(() => {
        searchParams = "view=market";
        corpusMock.mockReturnValue({ status: "present", value: corpus() });
    });

    it("each tab controls the one tabpanel, which is labeled by the selected tab", () => {
        render(<DataExplorer />);
        const tabs = screen.getAllByRole("tab");
        const panel = screen.getByRole("tabpanel");
        for (const tab of tabs) {
            expect(tab.getAttribute("aria-controls")).toBe(panel.id);
        }
        const selected = tabs.filter((t) => t.getAttribute("aria-selected") === "true");
        expect(selected).toHaveLength(1);
        expect(selected[0].id).toBeTruthy();
        expect(panel.getAttribute("aria-labelledby")).toBe(selected[0].id);
        expect(panel).toContainElement(screen.getByTestId("layer-boundary"));
    });

    it("roving tabindex: only the selected tab is in the tab order", () => {
        render(<DataExplorer />);
        for (const tab of screen.getAllByRole("tab")) {
            expect(tab.getAttribute("tabindex")).toBe(tab.getAttribute("aria-selected") === "true" ? "0" : "-1");
        }
    });

    it("arrow keys, Home and End move the selection along the row", () => {
        replaceMock.mockClear();
        render(<DataExplorer />);
        const tabs = screen.getAllByRole("tab");
        const viewOf = (t: HTMLElement) => t.dataset.testid!.replace("graph-view-", "");
        const first = tabs[0];
        expect(first.getAttribute("aria-selected")).toBe("true");
        fireEvent.keyDown(first, { key: "ArrowRight" });
        expect(replaceMock.mock.calls.at(-1)?.[0]).toContain(`view=${viewOf(tabs[1])}`);
        fireEvent.keyDown(first, { key: "ArrowLeft" });
        expect(replaceMock.mock.calls.at(-1)?.[0]).toContain(`view=${viewOf(tabs.at(-1)!)}`);
        fireEvent.keyDown(first, { key: "Home" });
        expect(replaceMock.mock.calls.at(-1)?.[0]).toContain(`view=${viewOf(tabs[0])}`);
        fireEvent.keyDown(first, { key: "End" });
        expect(replaceMock.mock.calls.at(-1)?.[0]).toContain(`view=${viewOf(tabs.at(-1)!)}`);
    });

    it("every tab is a 44px target (WCAG 2.5.5) on the tile radius", () => {
        render(<DataExplorer />);
        for (const tab of screen.getAllByRole("tab")) {
            const cls = tab.getAttribute("class") ?? "";
            expect(cls).toContain("min-h-11");
            expect(cls).toContain("rounded-tile");
            expect(cls).not.toMatch(/(^|\s)rounded(\s|$)/);
        }
    });
});

describe("DataExplorer — every row of the market, overlays and wallet layers names what backs it", () => {
    const ORDER = orderOf(PROCESS);
    const PROCESS_GRAPH = {
        boundary: "protocol-enforced",
        processes: new Map([[PROCESS, processOf(PROCESS, { orders: new Map([["o1", ORDER]]) })]]),
        topology: {
            getProcessesByBuyer: () => [],
            getOrdersBySeller: (w: string) => (w.toLowerCase() === SELLER ? [ORDER] : []),
        },
    };


    it("market: a market row is protocol-derived, grouped by provenance; each of its process rows is protocol-enforced", () => {
        searchParams = "view=market";
        corpusMock.mockReturnValue({
            status: "present",
            value: corpus({
                process: PROCESS_GRAPH,
                attributionByProcess: new Map([[PROCESS.toLowerCase(), MARKET.toLowerCase()]]),
            } as unknown as Partial<GraphCorpus>),
        });
        render(<DataExplorer />);
        expectOwnLabel(screen.getByTestId(`market-row-${MARKET}`), "protocol-derived", /provenance attestation/);
        expectOwnLabel(screen.getByTestId(`process-row-${PROCESS.toLowerCase()}`), "protocol-enforced", /order events/);
    });

    it("overlays: each overlay row is protocol-derived and says whether any content was read", () => {
        searchParams = "view=overlays";
        const entry = (decoded: unknown) => ({
            orderHash: ORDER.orderHash,
            processId: PROCESS,
            attester: SELLER,
            stage: 1,
            universe: "direct",
            blockNumber: 4,
            contentRef: `0x${"33".repeat(32)}`,
            decoded,
        });
        const OTHER_KEY = `0x${"b2".repeat(32)}`;
        corpusMock.mockReturnValue({
            status: "present",
            value: corpus({
                overlays: [
                    { boundary: "protocol-derived", clauseKey: KEY, spec: null, provenanceLeaf: false, entries: [entry(null)] },
                    { boundary: "protocol-derived", clauseKey: OTHER_KEY, spec: { clauseId: "x", title: "X" }, provenanceLeaf: false, entries: [entry({ a: "1" }), entry({ a: "2" })] },
                ],
            } as unknown as Partial<GraphCorpus>),
        });
        render(<DataExplorer />);
        expectOwnLabel(screen.getByTestId(`overlay-row-${KEY}`), "protocol-derived", /no content read/);
        expectOwnLabel(screen.getByTestId(`overlay-row-${OTHER_KEY}`), "protocol-derived", /attester's own content/);
    });

    it("wallet: each order row is protocol-enforced, derived from the order events", () => {
        searchParams = `view=wallet&wallet=${SELLER}`;
        corpusMock.mockReturnValue({ status: "present", value: corpus({ process: PROCESS_GRAPH } as unknown as Partial<GraphCorpus>) });
        render(<DataExplorer />);
        expectOwnLabel(screen.getByTestId(`wallet-row-${ORDER.orderHash}-seller`), "protocol-enforced", /order events/);
    });
});

describe("DataExplorer — the wallet layer's member row shows the member's own cover", () => {
    const WALLET = "0x7777777777777777777777777777777777777777";
    const COVER = "ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
    const branding = (cover: Record<string, string>) => ({ branding: cover, assets: {}, name: "Harbor Crane Co" });

    beforeEach(() => {
        brandingMock.value = null;
        brandingMock.wallets = [];
        searchParams = `view=wallet&wallet=${WALLET}`;
        corpusMock.mockReturnValue({ status: "present", value: corpus() });
    });

    it("renders the cover the member's profile names, read through its branding, with the member's own alt text", () => {
        brandingMock.value = branding({ coverImageURI: COVER, coverImageAlt: "Two cranes on the quay" });
        render(<DataExplorer />);
        const img = within(screen.getByTestId("wallet-member-cover")).getByRole("img");
        expect(img.getAttribute("alt")).toBe("Two cranes on the quay");
        expect(img.getAttribute("src")).toContain("bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy");
        expect(brandingMock.wallets).toContain(WALLET);
    });

    it("a member with no cover, or no profile, shows no image and nothing in its place", () => {
        brandingMock.value = branding({});
        const { unmount } = render(<DataExplorer />);
        expect(screen.queryByTestId("wallet-member-cover")).toBeNull();
        expect(document.querySelector("img")).toBeNull();
        unmount();
        brandingMock.value = null;
        render(<DataExplorer />);
        expect(screen.queryByTestId("wallet-member-cover")).toBeNull();
    });

    it("a cover named by a raw http(s) locator is never fetched, and nothing stands in for it", () => {
        brandingMock.value = branding({ coverImageURI: "https://tracker.example/pixel.png" });
        render(<DataExplorer />);
        expect(document.querySelector("img")).toBeNull();
    });

    it("a cover whose image fails to load leaves no image and no placeholder", () => {
        brandingMock.value = branding({ coverImageURI: COVER });
        render(<DataExplorer />);
        const holder = screen.getByTestId("wallet-member-cover");
        // No alt text named: the image is decorative, so it is found by its tag.
        fireEvent.error(holder.querySelector("img")!);
        expect(holder.querySelector("img")).toBeNull();
        expect(holder.innerHTML).toBe("");
    });

    it("an address that is not one reads no branding", () => {
        searchParams = "view=wallet&wallet=0x12";
        render(<DataExplorer />);
        expect(brandingMock.wallets).toEqual([]);
    });
});

/**
 * The belonging rosette on the wallet layer, for any wallet: drawn from the
 * corpus the explorer read, the wallet's profile where it has one, and the
 * balances asked for. Mutations caught: the rosette dropped from the layer or
 * drawn only for a wallet with a profile; a wallet with no profile told as a
 * profile naming nothing; a profile or a balance that failed or is still
 * being read told as an answer.
 */
describe("DataExplorer — the wallet layer draws the wallet's belonging rosette", () => {
    const { SELLER, TOKEN: SOLD_IN } = parties;
    const rosette = () => screen.getByTestId("wallet-belonging");
    const rings = (kind: "token" | "design") => [...rosette().querySelectorAll(`circle[data-ring="${kind}"]`)];
    const openWallet = async (wallet: string = SELLER) => {
        searchParams = `view=wallet&wallet=${wallet}`;
        const utils = render(<DataExplorer />);
        await flush();
        return utils;
    };

    beforeEach(() => {
        analystUrlMock.mockReturnValue(null);
        statusMock.mockReturnValue(null);
        brandingMock.value = null;
        belongingMock.catalogs = { read: { status: "present", value: [] } };
        belongingMock.client = () => ({ readContract: async () => 5n });
        corpusMock.mockReturnValue({ status: "present", value: belongingCorpus({ designByProcess: new Map() } as Partial<GraphCorpus>) });
    });

    it("a wallet with no profile: the rings are what it took part in, with the balances asked for, and the profile's line says it has none", async () => {
        await openWallet();
        expect(rings("token")).toHaveLength(1);
        expect(rings("design").map((c) => c.getAttribute("data-within"))).toEqual(["T1"]);
        expect(screen.getByTestId("belonging-source-profile").textContent).toContain("This wallet has no member profile among those this page read");
        expect(screen.getByTestId("belonging-source-participation").textContent).toContain("it took part in 1 token and under 1 process design");
        expect(screen.getByTestId("belonging-source-holdings").textContent).toContain("asked of the 1 token listed here and of no other; 1 of them answered with a balance above zero");
        expect(screen.getByTestId(`belonging-token-${SOLD_IN}`).textContent).toBe(
            "T1 TKN: holds some now; took part in 1 process in it (0 orders as buyer, 1 as seller); gates D1.",
        );
        expect(screen.getByTestId(`belonging-design-${GATED}`).textContent).toBe(
            "D1 Equipment hire: took part in 1 process under it (0 orders as buyer, 1 as seller); token-gated in T1 TKN.",
        );
        expect(within(screen.getByTestId("belonging-tokens")).getByRole("link")).toHaveAttribute("href", tokenMarketHref(SOLD_IN));
        expect(within(screen.getByTestId("belonging-designs")).getByRole("link")).toHaveAttribute("href", designMarketHref(GATED));
        const text = rosette().textContent ?? "";
        expect(text).not.toMatch(/None named|named in its profile|names 0 tokens/);
        expect(text).not.toMatch(ERROR_TEXT);
        expect(text).not.toMatch(/member of|eligible|verified|permission|whitelist|access/i);
    });

    it("stands under the layer's heading, one level down, and says what backs it", async () => {
        await openWallet();
        expect(within(rosette()).getByRole("heading", { level: 3 }).textContent).toBe("Belonging");
        expect(within(rosette()).getAllByRole("heading", { level: 4 })).toHaveLength(2);
        expect(within(rosette()).queryByRole("heading", { level: 2 })).toBeNull();
        // The explorer's rosette has its own id; a member's page keeps "member-belonging".
        expect(screen.queryByTestId("member-belonging")).toBeNull();
        expect(within(rosette()).getByTestId("wallet-belonging-backing").textContent).toMatch(/not one of this layer.s rows[\s\S]*provenance attestation/);
    });

    it("a wallet with a profile: what the profile names and binds is drawn beside what it took part in", async () => {
        belongingMock.catalogs = { read: { status: "present", value: [{ address: SELLER.toUpperCase().replace("0X", "0x"), ...BELONGING_PROFILE }] } };
        await openWallet();
        expect(screen.getByTestId("belonging-source-profile").textContent).toContain("Its profile names 1 token and binds 2 process designs");
        expect(rings("token")).toHaveLength(1);
        expect(rings("design")).toHaveLength(3);
        expect(screen.getByTestId(`belonging-token-${SOLD_IN}`).textContent).toMatch(/^T1 TKN: named in its profile; holds some now; took part in 1 process/);
        expect(screen.getByTestId(`belonging-design-${GATED}`).textContent).toContain("not bound in its profile; took part in 1 process under it");
        expect(screen.getByTestId(`belonging-design-${UNGATED}`).textContent).toContain("bound in its profile; took part in no process under it that this page read");
        expect(screen.getByTestId(`belonging-design-${UNLOADED}`).textContent).toContain("token gate not read");
    });

    it("another wallet's profile is not this wallet's", async () => {
        belongingMock.catalogs = { read: { status: "present", value: [{ address: parties.SELLER_2, ...BELONGING_PROFILE }] } };
        await openWallet();
        expect(screen.getByTestId("belonging-source-profile").textContent).toContain("has no member profile");
        expect(rings("design")).toHaveLength(1);
    });

    it("failed reads: the profile and the balances each say so, and what the wallet took part in stays drawn", async () => {
        belongingMock.catalogs = { read: FAILED };
        belongingMock.client = () => { throw new Error("no endpoint answers"); };
        await openWallet();
        expect(screen.getByTestId("belonging-source-profile").textContent).toMatch(ERROR_TEXT);
        expect(screen.getByTestId("belonging-source-holdings").textContent).toMatch(ERROR_TEXT);
        expect(screen.getByTestId("belonging-source-participation").textContent).not.toMatch(ERROR_TEXT);
        expect(rings("token")).toHaveLength(1);
        expect(screen.getByTestId(`belonging-token-${SOLD_IN}`).textContent).toBe(
            "T1 TKN: profile not read; balance not read; took part in 1 process in it (0 orders as buyer, 1 as seller); gates D1.",
        );
        expect(rosette().textContent).not.toMatch(/has no member profile|holds none/);
    });

    it("pending reads: the profile is not read yet, no balance is asked before it answers, and nothing is told as failed or as none", async () => {
        belongingMock.catalogs = { read: PENDING };
        const asked = vi.fn(async () => 5n);
        belongingMock.client = () => ({ readContract: asked });
        await openWallet();
        expect(screen.getByTestId("belonging-source-profile").textContent).toBe("Not read yet: the member profiles are being read.");
        expect(screen.getByTestId("belonging-source-holdings")).toHaveAttribute("data-source-state", "pending");
        expect(asked).not.toHaveBeenCalled();
        expect(screen.getByTestId(`belonging-token-${SOLD_IN}`).textContent).toMatch(/^T1 TKN: profile not read; balance not read; took part in 1 process/);
        expect(rosette().textContent).not.toMatch(ERROR_TEXT);
        expect(rosette().textContent).not.toMatch(/has no member profile|None named/);
    });

    it("a wallet in no order that was read, with no profile: each line is an answer, no balance is asked and no ring is drawn", async () => {
        const asked = vi.fn(async () => 5n);
        belongingMock.client = () => ({ readContract: asked });
        await openWallet(parties.WALLET);
        expect(rosette().querySelector("svg")).toBeNull();
        expect(screen.getByTestId("belonging-source-participation").textContent).toContain("This page read no order this wallet took part in");
        expect(screen.getByTestId("belonging-source-holdings").textContent).toContain("no balance was asked for");
        expect(asked).not.toHaveBeenCalled();
        expect(screen.getByTestId("wallet-empty")).toBeInTheDocument();
    });

    it("no rosette without a wallet to read, or without the corpus", async () => {
        const typed = await openWallet("0x12");
        expect(screen.queryByTestId("wallet-belonging")).toBeNull();
        typed.unmount();
        const none = await openWallet("");
        expect(screen.queryByTestId("wallet-belonging")).toBeNull();
        none.unmount();
        corpusMock.mockReturnValue(FAILED);
        await openWallet();
        expect(screen.getByTestId("corpus-read-failed")).toBeInTheDocument();
        expect(screen.queryByTestId("wallet-belonging")).toBeNull();
    });
});

/**
 * The wallet view's amounts: what the wallet locked, paid, received and had
 * refunded, and its statements, each stated with the scope it was read in.
 * Mutations caught: a figure shown where the range read is not known; a
 * figure without its scope; an order whose payout was not read counted as
 * refunded or paid.
 */
describe("DataExplorer — the wallet's amounts carry the scope they were read in", () => {
    const BUYER = "0x00000000000000000000000000000000000000b1";
    const SELLER = "0x00000000000000000000000000000000000000a1";
    const P1 = `0x${"01".repeat(32)}`;
    const O1 = `0x${"02".repeat(32)}`;
    const O2 = `0x${"03".repeat(32)}`;
    const SCOPE = {
        chainId: 31337,
        endpoint: "page.example",
        fromBlock: 0n,
        toBlock: 10n,
        contracts: ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222"],
    } as GraphCorpus["scope"];
    const commit = (orderHash: string, payment: bigint, runningTotal: bigint, blockNumber: number) => ({
        orderHash, processId: P1, buyer: BUYER, seller: SELLER, token: TOKEN, payment, runningTotal,
        checkoutHash: `0x${"5c".repeat(32)}`, salt: 1n, commitDeadline: 9_999_999_999n, blockNumber, transactionHash: null,
    });
    /** One resolved process of two orders; `withSecondPayout` false leaves the
     *  second order's OrderResolved unread. */
    const events = (withSecondPayout: boolean) => ({
        orderCommitted: [commit(O1, 100n, 100n, 1), commit(O2, 50n, 150n, 2)],
        orderResolved: [
            { orderHash: O1, processId: P1, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 5 },
            ...(withSecondPayout ? [{ orderHash: O2, processId: P1, sellerPayout: 350n, buyerPayout: 50n, blockNumber: 5 }] : []),
        ],
        processResolved: [{ processId: P1, buyer: BUYER, orderCount: 2n, blockNumber: 5 }],
    }) as unknown as Parameters<typeof projectProcessGraph>[0];
    const walletCorpus = (scope: GraphCorpus["scope"], withSecondPayout = true) => corpus({
        scope,
        process: projectProcessGraph(events(withSecondPayout)),
        resolution: projectResolutionGraph(events(withSecondPayout)),
    });

    it("states the endpoint, chain, block range and contracts beside the figures", () => {
        searchParams = `view=wallet&wallet=${BUYER}`;
        corpusMock.mockReturnValue({ status: "present", value: walletCorpus(SCOPE) });
        render(<DataExplorer />);
        const panel = screen.getByTestId("wallet-ledger");
        expect(within(panel).getByTestId("wallet-ledger-scope").textContent)
            .toMatch(/Read through page\.example on chain 31337, blocks 0 to 10, from the logs of/);
        const buyer = within(panel).getByTestId(`wallet-ledger-buyer-${TOKEN}`).textContent!;
        // Locked 2P per order; paid P per order; refunded P per order.
        expect(buyer).toContain("locked 300 (base units");
        expect(buyer).toContain("paid 150 (base units");
        expect(buyer).toContain("refunded 150 (base units");
        expect(buyer).toContain("still locked 0 (base units");
        expect(within(panel).getByTestId("document-financial-statements-wallet")).toBeInTheDocument();
        expect(within(panel).queryByTestId("wallet-ledger-unread")).toBeNull();
    });

    it("shows no figure where the range read is not known", () => {
        searchParams = `view=wallet&wallet=${BUYER}`;
        corpusMock.mockReturnValue({ status: "present", value: walletCorpus(null) });
        render(<DataExplorer />);
        expect(screen.getByTestId("wallet-ledger-no-scope")).toBeInTheDocument();
        expect(screen.queryByTestId("wallet-ledger")).toBeNull();
        expect(screen.queryByTestId("document-financial-statements-wallet")).toBeNull();
    });

    it("lists an order whose payout was not read, and counts it in no figure", () => {
        searchParams = `view=wallet&wallet=${BUYER}`;
        corpusMock.mockReturnValue({ status: "present", value: walletCorpus(SCOPE, false) });
        render(<DataExplorer />);
        const panel = screen.getByTestId("wallet-ledger");
        expect(within(panel).getByTestId("wallet-ledger-unread").textContent).toContain(O2);
        const buyer = within(panel).getByTestId(`wallet-ledger-buyer-${TOKEN}`).textContent!;
        expect(buyer).toContain("paid 100 (base units");
        expect(buyer).toContain("still locked 0 (base units");
        const statement = within(panel).getByTestId("document-financial-statements-wallet").textContent!;
        expect(statement).not.toContain(O2);
    });
});
