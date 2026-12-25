import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import "../support/registryExplorerQuiet";
import { fireEvent, render, screen } from "@testing-library/react";
import { pinSpec } from "../lib/primeClauseSpecs";
import { _resetClauseSpecCache_TESTING_ONLY, defaultClauseSpecFetcher, getClauseSpecLoadError, loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";

const replaceMock = vi.fn();
vi.mock("next/navigation", () => ({
    usePathname: () => "/registries",
    useRouter: () => ({ replace: replaceMock }),
    useSearchParams: () => new URLSearchParams(searchParams),
}));
let searchParams = "family=clauses";

const clauseEventsMock = vi.fn();
vi.mock("@/lib/registries/useClauseRegistry", () => ({ useAllRegisteredClauses: () => clauseEventsMock() }));
const processDesignsMock = vi.fn();
vi.mock("@/lib/registries/processDesignChoices", () => ({ useProcessDesignChoices: () => processDesignsMock() }));

import { RegistryExplorer } from "@/components/registries/RegistryExplorer";
import { loadPinned, pinMinimalSpec } from "../support/pinnedSpec";

/** A clause under the logistics article, which two cases list. */
const cargo = pinMinimalSpec("figaro-cargo", "Cargo", "logistics");

/** The registry row for one clause key: the key and the URI it is pinned at. */
const ev = (clauseKey: string) => ({
    clauseKey, contentURI: `ipfs://${clauseKey}`, transactionHash: "0x",
    registeredBy: "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", blockNumber: 1n, stakeWithdrawn: false,
});

const present = (value: unknown) => ({ read: { status: "present", value } });

describe("RegistryExplorer — a row only once its content resolves; a failed read renders nothing", () => {
    beforeEach(() => { _resetClauseSpecCache_TESTING_ONLY(); processDesignsMock.mockReturnValue(present([])); });
    afterEach(() => { _resetClauseSpecCache_TESTING_ONLY(); });

    it("a clause whose spec has not resolved, or failed verification, is no row — no hash as its name, no placeholder article", async () => {
        searchParams = "family=clauses&sort=article";
        const noArticle = pinMinimalSpec("figaro-noarticle", "No article");
        const other = pinMinimalSpec("figaro-other", "Other");
        const FRESH = `0x${"f1".repeat(32)}` as const;
        const BAD = `0x${"ba".repeat(32)}` as const;
        setClauseSpecFetcher(async (uri) => {
            if (uri === `ipfs://${noArticle.clauseKey}`) return noArticle.bytes;
            if (uri === `ipfs://${BAD}`) return other.bytes; // bytes that are not BAD's
            throw new Error("504");
        });
        await loadClauseSpec(noArticle.clauseKey, `ipfs://${noArticle.clauseKey}`);
        await loadClauseSpec(BAD, `ipfs://${BAD}`).catch(() => undefined);
        clauseEventsMock.mockReturnValue(present([ev(noArticle.clauseKey), ev(FRESH), ev(BAD)]));

        render(<RegistryExplorer />);

        expect(screen.getByText(noArticle.clauseKey)).toBeInTheDocument();
        expect(document.body.textContent).toContain("No article · figaro-noarticle v1");
        expect(screen.queryByText(FRESH)).toBeNull();
        expect(screen.queryByText(BAD)).toBeNull();
        expect(document.body.textContent).not.toMatch(/unclassified|content unavailable|not served by the gateway/);
    });

    describe("the default fetcher holds the served bytes to the registered CID", () => {
        // The spec's canonical bytes and the CIDv0 Kubo's `add` reports for them
        // (`ipfs add -nQ`), the form `pinBlob` and the seeding pin under.
        const HELD = { clauseId: "figaro-cid-held", version: 1, title: "Held", description: "d", fields: [{ name: "x", type: "string", required: true }], block: { design: { article: "logistics" } } };
        const HELD_CID = "QmfZVv8kLycpw8J12uud8VTJrcP2x68toSasec84tW8Ave";
        // The same protocol half under another `block`: the clause key is the same.
        const SWAPPED = { ...HELD, block: { design: { article: "finance" } } };

        function serveOverGateway(bytes: string): void {
            vi.stubGlobal("fetch", vi.fn(async () => new Response(bytes, { status: 200 })));
            setClauseSpecFetcher(defaultClauseSpecFetcher);
        }
        afterEach(() => { vi.unstubAllGlobals(); });

        it("the bytes the registrant pinned load: the registry page shows the clause's row", async () => {
            searchParams = "family=clauses";
            const held = pinSpec(HELD);
            serveOverGateway(held.bytes);
            await loadClauseSpec(held.clauseKey, `ipfs://${HELD_CID}`);
            clauseEventsMock.mockReturnValue(present([{ ...ev(held.clauseKey), contentURI: `ipfs://${HELD_CID}` }]));

            render(<RegistryExplorer />);

            expect(screen.getByText(held.clauseKey)).toBeInTheDocument();
            expect(document.body.textContent).toContain("Held · figaro-cid-held v1");
        });

        it("a spec served with a swapped block under the registered CID is refused: the registry page shows no row for the clause and no failure text", async () => {
            searchParams = "family=clauses";
            const held = pinSpec(HELD);
            const swapped = pinSpec(SWAPPED);
            expect(swapped.clauseKey).toBe(held.clauseKey);
            serveOverGateway(swapped.bytes);
            await expect(loadClauseSpec(held.clauseKey, `ipfs://${HELD_CID}`)).rejects.toThrow(/do not hash to its CID/);
            expect(getClauseSpecLoadError(held.clauseKey)).toMatch(/^content-address failure/);
            clauseEventsMock.mockReturnValue(present([{ ...ev(held.clauseKey), contentURI: `ipfs://${HELD_CID}` }]));

            render(<RegistryExplorer />);

            expect(screen.queryByText(held.clauseKey)).toBeNull();
            expect(document.body.textContent).not.toContain("figaro-cid-held");
            expect(document.body.textContent).not.toMatch(/content-address|do not hash|unavailable/);
        });

        it("a URI that names no CID the frontend can verify is refused the same way: the registry page shows no row", async () => {
            searchParams = "family=clauses";
            const held = pinSpec(HELD);
            serveOverGateway(held.bytes);
            await expect(loadClauseSpec(held.clauseKey, "https://example.org/held.json")).rejects.toThrow(/names no CID/);
            clauseEventsMock.mockReturnValue(present([{ ...ev(held.clauseKey), contentURI: "https://example.org/held.json" }]));

            render(<RegistryExplorer />);

            expect(screen.queryByText(held.clauseKey)).toBeNull();
        });
    });

    it("a FAILED registry read says so for the family — no row, no count, no empty state, no loading line", () => {
        searchParams = "family=clauses";
        clauseEventsMock.mockReturnValue({ read: { status: "failed" } });
        render(<RegistryExplorer />);
        expect(screen.queryByTestId("registry-count")).toBeNull();
        expect(screen.queryByTestId("registry-empty")).toBeNull();
        expect(screen.queryByTestId("registry-loading")).toBeNull();
        expect(document.body.textContent).not.toMatch(/read failed|RPC endpoint/);
        expect(screen.getByTestId("registry-read-failed").textContent)
            .toBe("The network could not be read for the registry, so nothing is shown here.");
        expect(document.querySelectorAll("main li, ul li")).toHaveLength(0);
    });

    it("a PENDING registry read shows the loading line and no count, no empty state, no failure line", () => {
        searchParams = "family=clauses";
        clauseEventsMock.mockReturnValue({ read: { status: "pending" } });
        render(<RegistryExplorer />);
        expect(screen.getByTestId("registry-loading").textContent).toBe("Reading the registry\u2026");
        expect(screen.queryByTestId("registry-count")).toBeNull();
        expect(screen.queryByTestId("registry-empty")).toBeNull();
        expect(screen.queryByTestId("registry-read-failed")).toBeNull();
    });

    it("\"process designs composing it\" carries the clause facet INTO the process designs family — the family change resets only what the click did not set", async () => {
        searchParams = "family=clauses&article=logistics";
        await loadPinned(cargo, `ipfs://${cargo.clauseKey}`);
        clauseEventsMock.mockReturnValue(present([ev(cargo.clauseKey)]));
        replaceMock.mockClear();

        render(<RegistryExplorer />);
        fireEvent.click(screen.getByRole("button", { name: "process designs composing it" }));

        expect(replaceMock).toHaveBeenCalledTimes(1);
        const url = String(replaceMock.mock.calls[0][0]);
        expect(url).toContain("family=process-designs");
        expect(url).toContain(`clause=${cargo.clauseKey}`);
        // The clauses-only article facet is dropped by the family change.
        expect(url).not.toContain("article=");
    });

    it("a process design still loading is no row; a loaded one shows its name and summary", () => {
        searchParams = "family=process-designs";
        clauseEventsMock.mockReturnValue(present([]));
        processDesignsMock.mockReturnValue(present([
            { slug: "process-design-fresh", registeredBy: "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", processDesignHash: "0x1", contentURI: "ipfs://a", blockNumber: 2n, networkTargets: [], state: "loading", name: "process-design-fresh", agreementCount: null, clauses: null, hydratedProcessDesign: null },
            { slug: "process-design-named", registeredBy: "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", processDesignHash: "0x2", contentURI: "ipfs://b", blockNumber: 3n, networkTargets: [], state: "loaded", name: "Containerized import chain", agreementCount: 3, clauses: [], hydratedProcessDesign: { processDesign: { name: "Containerized import chain", summary: "Six bonded parties move a container.", agreements: [] }, agreements: {} } },
        ]));

        render(<RegistryExplorer />);

        expect(screen.queryByTestId("process-design-view-process-design-fresh")).toBeNull();
        expect(screen.getByTestId("process-design-view-process-design-named").textContent).toBe("Containerized import chain");
        expect(screen.getByText("Six bonded parties move a container.")).toBeTruthy();
    });
});

describe("RegistryExplorer — the family tabs are a WAI-ARIA tab set with 44px targets", () => {
    beforeEach(() => {
        searchParams = "family=clauses";
        clauseEventsMock.mockReturnValue(present([]));
        processDesignsMock.mockReturnValue(present([]));
    });

    it("each tab controls the one tabpanel, which is labeled by the selected tab and holds the results", () => {
        render(<RegistryExplorer />);
        const tabs = screen.getAllByRole("tab");
        const panel = screen.getByRole("tabpanel");
        for (const tab of tabs) expect(tab.getAttribute("aria-controls")).toBe(panel.id);
        const selected = tabs.filter((t) => t.getAttribute("aria-selected") === "true");
        expect(selected).toHaveLength(1);
        expect(selected[0].id).toBeTruthy();
        expect(panel.getAttribute("aria-labelledby")).toBe(selected[0].id);
        expect(panel).toContainElement(screen.getByTestId("registry-search"));
        expect(panel).toContainElement(screen.getByTestId("registry-count"));
    });

    it("roving tabindex: only the selected tab is in the tab order", () => {
        render(<RegistryExplorer />);
        for (const tab of screen.getAllByRole("tab")) {
            expect(tab.getAttribute("tabindex")).toBe(tab.getAttribute("aria-selected") === "true" ? "0" : "-1");
        }
    });

    it("arrow keys, Home and End move the selection along the row", () => {
        replaceMock.mockClear();
        render(<RegistryExplorer />);
        const tabs = screen.getAllByRole("tab");
        const familyOf = (t: HTMLElement) => t.dataset.testid!.replace("registry-family-", "");
        const first = tabs[0];
        expect(first.getAttribute("aria-selected")).toBe("true");
        fireEvent.keyDown(first, { key: "ArrowRight" });
        expect(replaceMock.mock.calls.at(-1)?.[0]).toContain(`family=${familyOf(tabs[1])}`);
        fireEvent.keyDown(first, { key: "ArrowLeft" });
        expect(replaceMock.mock.calls.at(-1)?.[0]).toContain(`family=${familyOf(tabs.at(-1)!)}`);
        fireEvent.keyDown(first, { key: "Home" });
        expect(replaceMock.mock.calls.at(-1)?.[0]).toContain(`family=${familyOf(tabs[0])}`);
        fireEvent.keyDown(first, { key: "End" });
        expect(replaceMock.mock.calls.at(-1)?.[0]).toContain(`family=${familyOf(tabs.at(-1)!)}`);
    });

    it("every tab carries the class tokens of a 44px target on the tile radius (a style guard of the class list, not of layout)", () => {
        render(<RegistryExplorer />);
        for (const tab of screen.getAllByRole("tab")) {
            const cls = tab.getAttribute("class") ?? "";
            expect(cls).toContain("min-h-11");
            expect(cls).toContain("rounded-tile");
            expect(cls).not.toMatch(/(^|\s)rounded(\s|$)/);
        }
    });
});

describe("RegistryExplorer — the search field and the facet selects are the §7 form controls", () => {
    beforeEach(() => { _resetClauseSpecCache_TESTING_ONLY(); processDesignsMock.mockReturnValue(present([])); });
    afterEach(() => { _resetClauseSpecCache_TESTING_ONLY(); });

    it("each carries the class tokens of a 44px target on the tile radius and the focus token's ring (a style guard of the class list)", async () => {
        searchParams = "family=clauses";
        await loadPinned(cargo, `ipfs://${cargo.clauseKey}`);
        clauseEventsMock.mockReturnValue(present([ev(cargo.clauseKey)]));

        render(<RegistryExplorer />);

        for (const id of ["registry-search", "registry-sort", "registry-stake", "registry-article"]) {
            const cls = screen.getByTestId(id).getAttribute("class") ?? "";
            expect(cls).toContain("min-h-11");
            expect(cls).toContain("rounded-tile");
            expect(cls).toContain("focus-visible:ring-focus");
            expect(cls).not.toMatch(/(^|\s)rounded(\s|$)/);
            expect(cls).not.toMatch(/\[[^\]]*\]/);
        }
    });
});
