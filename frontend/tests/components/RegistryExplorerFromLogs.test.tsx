/**
 * The join from the list of keys to the registry page's rows: the clause
 * rows `RegistryExplorer` shows come from encoded `Registered` and
 * `WithdrawalRequested` logs, read by the real clause hook
 * (`useAllRegisteredClauses`), and the page's own selection decides which of
 * them a visitor sees.
 *
 * Proves: a clause whose stake stands is a row; a clause whose stake was
 * withdrawn is no row until the visitor asks for withdrawn entries; a
 * withdrawal under another kind at a clause's key withdraws no clause. Does
 * not prove the reads of the process designs and the members, which are
 * doubles here.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import "../support/registryExplorerQuiet";
import "../support/noProcessDesigns";
import { render, screen, waitFor } from "@testing-library/react";
import { keyRegistryLog } from "../support/registeredLog";
import { pinMinimalSpec } from "../support/pinnedSpec";
import { _resetClauseSpecCache_TESTING_ONLY, loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";

const mocks = vi.hoisted(() => ({ cachedGetContractEvents: vi.fn(), searchParams: "family=clauses" }));
const REGISTRANT = ANVIL_ACCOUNTS[1];

vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/registries", () => new URLSearchParams(mocks.searchParams)));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).idleContractsWagmiMock(() => REGISTRANT));
vi.mock("@/lib/core/eventCache", async () => (await import("../support/historyViewMock")).contractEventsCacheMock((...a: unknown[]) => mocks.cachedGetContractEvents(...a)));
vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("../support/registryNet")).keyRegistryAt(await importOriginal<typeof import("@/lib/registries/contracts")>(), "0x3333333333333333333333333333333333333333"));

import { AGREEMENT_KIND, CLAUSE_KIND } from "@figaro-protocol/sdk";
import { RegistryExplorer } from "@/components/registries/RegistryExplorer";
import { RegistryCountLink } from "@/components/registries/RegistryCountLink";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

const STANDING = pinMinimalSpec("test-standing", "Standing clause");
const WITHDRAWN = pinMinimalSpec("test-withdrawn", "Withdrawn clause");
// A second standing clause, so a count of standing clauses differs from a count of withdrawn ones.
const ALSO_STANDING = pinMinimalSpec("test-also-standing", "Also standing clause");

describe("RegistryExplorer over the list of keys' own logs", () => {
    beforeEach(async () => {
        _resetClauseSpecCache_TESTING_ONLY();
        setClauseSpecFetcher(async (uri) => {
            const hit = [STANDING, WITHDRAWN, ALSO_STANDING].find((s) => uri === `ipfs://${s.clauseKey}`);
            if (!hit) throw new Error("504");
            return hit.bytes;
        });
        await loadClauseSpec(STANDING.clauseKey, `ipfs://${STANDING.clauseKey}`);
        await loadClauseSpec(WITHDRAWN.clauseKey, `ipfs://${WITHDRAWN.clauseKey}`);
        await loadClauseSpec(ALSO_STANDING.clauseKey, `ipfs://${ALSO_STANDING.clauseKey}`);
        const registered = [
            keyRegistryLog("Registered", { kind: CLAUSE_KIND, key: STANDING.clauseKey, registeredBy: REGISTRANT, contentURI: `ipfs://${STANDING.clauseKey}` }, 4n),
            keyRegistryLog("Registered", { kind: CLAUSE_KIND, key: WITHDRAWN.clauseKey, registeredBy: REGISTRANT, contentURI: `ipfs://${WITHDRAWN.clauseKey}` }, 5n),
            keyRegistryLog("Registered", { kind: CLAUSE_KIND, key: ALSO_STANDING.clauseKey, registeredBy: REGISTRANT, contentURI: `ipfs://${ALSO_STANDING.clauseKey}` }, 8n),
        ];
        const withdrawn = [
            keyRegistryLog("WithdrawalRequested", { kind: CLAUSE_KIND, key: WITHDRAWN.clauseKey, registeredBy: REGISTRANT, amount: 1n, releaseAt: 1n }, 6n),
            // A withdrawal under another kind at the standing clause's key withdraws no clause.
            keyRegistryLog("WithdrawalRequested", { kind: AGREEMENT_KIND, key: STANDING.clauseKey, registeredBy: REGISTRANT, amount: 1n, releaseAt: 1n }, 7n),
        ];
        mocks.cachedGetContractEvents.mockReset();
        mocks.cachedGetContractEvents.mockImplementation(
            async (_chainId: number, q: { eventName: string }) => (q.eventName === "Registered" ? registered : withdrawn),
        );
    });
    afterEach(() => { _resetClauseSpecCache_TESTING_ONLY(); });

    it("shows the clause whose stake stands and no row for the withdrawn one", async () => {
        mocks.searchParams = "family=clauses";
        render(<RegistryExplorer />);
        await waitFor(() => expect(screen.getByText(STANDING.clauseKey)).toBeInTheDocument());
        expect(document.body.textContent).toContain("Standing clause · test-standing v1");
        expect(screen.queryByText(WITHDRAWN.clauseKey)).toBeNull();
        expect(document.body.textContent).not.toContain("Withdrawn clause");
    });

    it("shows the withdrawn clause alone when the visitor asks for withdrawn entries", async () => {
        mocks.searchParams = "family=clauses&stake=withdrawn";
        render(<RegistryExplorer />);
        await waitFor(() => expect(screen.getByText(WITHDRAWN.clauseKey)).toBeInTheDocument());
        expect(screen.queryByText(STANDING.clauseKey)).toBeNull();
        expect(screen.queryByText(ALSO_STANDING.clauseKey)).toBeNull();
    });

    it("the count line's total is the set its sentence names: live, withdrawn, or every registration read", async () => {
        // Three clauses were registered and one stake was withdrawn.
        const countFor = async (query: string, row: string) => {
            mocks.searchParams = query;
            const view = render(<RegistryExplorer />);
            await waitFor(() => expect(screen.getByText(row)).toBeInTheDocument());
            const text = screen.getByTestId("registry-count").textContent;
            view.unmount();
            return text;
        };
        expect(await countFor("family=clauses", STANDING.clauseKey)).toBe("2 of 2 clauses with a live stake.");
        expect(await countFor("family=clauses&stake=withdrawn", WITHDRAWN.clauseKey)).toBe("1 of 1 clauses whose stake was withdrawn.");
        expect(await countFor("family=clauses&stake=all", WITHDRAWN.clauseKey)).toBe("3 of 3 clauses.");
        expect(await countFor("family=clauses&stake=all&q=test-withdrawn", WITHDRAWN.clauseKey)).toBe("1 of 3 clauses match.");
    });

    it("the count a concept page shows is the number of rows the explorer lands on: the withdrawn clause is not counted", async () => {
        render(<RegistryCountLink family="clauses" />);
        // Three clauses were registered and one stake was withdrawn.
        await waitFor(() => expect(screen.getByTestId("registry-count-clauses").textContent).toContain("2 clauses are registered"));
    });

    it("a clause whose document no gateway serves is counted on both pages, and the explorer says it has no row", async () => {
        const unserved = `0x${"ee".repeat(32)}` as const;
        const scan = mocks.cachedGetContractEvents.getMockImplementation()!;
        mocks.cachedGetContractEvents.mockImplementation(async (chainId: number, q: { eventName: string }) => [
            ...await scan(chainId, q),
            ...(q.eventName === "Registered"
                ? [keyRegistryLog("Registered", { kind: CLAUSE_KIND, key: unserved, registeredBy: REGISTRANT, contentURI: `ipfs://${unserved}` }, 9n)]
                : []),
        ]);
        mocks.searchParams = "family=clauses";
        render(<><RegistryCountLink family="clauses" /><RegistryExplorer /></>);
        await waitFor(() => expect(screen.getByText(STANDING.clauseKey)).toBeInTheDocument());
        expect(screen.getByTestId("registry-count-clauses").textContent).toContain("3 clauses are registered");
        expect(screen.getByTestId("registry-count").textContent).toBe("2 of 3 clauses with a live stake.");
        expect(screen.getByTestId("registry-without-document").textContent).toContain("1 of them has no row");
    });
});
