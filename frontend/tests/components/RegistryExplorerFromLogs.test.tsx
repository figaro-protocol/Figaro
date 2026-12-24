/**
 * The join from the list of keys to the registry page's rows: the clause
 * rows `RegistryExplorer` shows come from encoded `Registered` and
 * `DepositWithdrawn` logs, read by the real clause hook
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
import { render, screen, waitFor } from "@testing-library/react";
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, getAbiItem, type Abi, type Hex } from "viem";
import { pinSpec } from "../lib/primeClauseSpecs";
import { _resetClauseSpecCache_TESTING_ONLY, loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";

const mocks = vi.hoisted(() => ({ cachedGetContractEvents: vi.fn(), searchParams: "family=clauses" }));
const KEY_REGISTRY = "0x3333333333333333333333333333333333333333";
const REGISTRANT = ANVIL_ACCOUNTS[1];

vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/registries", () => new URLSearchParams(mocks.searchParams)));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).idleContractsWagmiMock(() => REGISTRANT));
vi.mock("@/lib/core/eventCache", async () => (await import("../support/historyViewMock")).contractEventsCacheMock((...a: unknown[]) => mocks.cachedGetContractEvents(...a)));
vi.mock("@/lib/registries/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/contracts")>();
    return { ...actual, REGISTRY_CONTRACTS: { ...actual.REGISTRY_CONTRACTS, keyRegistry: "0x3333333333333333333333333333333333333333" }, getKeyRegistry: () => "0x3333333333333333333333333333333333333333" };
});
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, loadedCount: 0, total: 0, errors: [], version: 1 }) }));
vi.mock("@/lib/registries/assemblyChoices", () => ({ useAssemblyChoices: () => ({ read: { status: "present", value: [] } }) }));
vi.mock("@/lib/registries/useRegisteredMembers", () => ({ useRegisteredMembers: () => ({ read: { status: "present", value: [] } }) }));
vi.mock("@/components/assemblies/AssemblyShapeLine", () => ({ AssemblyShapeLine: () => null }));

import { AGREEMENT_KIND, CLAUSE_KIND, KEY_REGISTRY_ABI } from "@figaro-protocol/sdk";
import { RegistryExplorer } from "@/components/registries/RegistryExplorer";
import { RegistryCountLink } from "@/components/registries/RegistryCountLink";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

/** One log as viem's `getContractEvents` returns it: the topics and data
 *  ABI-encoded, and the `args` decoded back from them. */
function rawLog(eventName: string, args: Record<string, unknown>, blockNumber: bigint) {
    const abi = KEY_REGISTRY_ABI as Abi;
    const item = getAbiItem({ abi, name: eventName }) as unknown as { inputs: { name: string; indexed?: boolean }[] };
    const topics = encodeEventTopics({ abi, eventName, args } as never) as Hex[];
    const unindexed = item.inputs.filter((i) => !i.indexed);
    const data = encodeAbiParameters(unindexed as never, unindexed.map((i) => args[i.name]) as never);
    const decoded = decodeEventLog({ abi, topics: topics as [Hex, ...Hex[]], data });
    return { args: decoded.args, eventName: decoded.eventName, topics, data, address: KEY_REGISTRY, blockNumber, logIndex: 0, transactionHash: `0x${"ee".repeat(32)}` };
}

const spec = (clauseId: string, title: string) => pinSpec({
    clauseId, version: 1, title, description: "d", fields: [{ name: "x", type: "string", required: true }],
});
const STANDING = spec("test-standing", "Standing clause");
const WITHDRAWN = spec("test-withdrawn", "Withdrawn clause");
// A second standing clause, so a count of standing clauses differs from a count of withdrawn ones.
const ALSO_STANDING = spec("test-also-standing", "Also standing clause");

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
            rawLog("Registered", { kind: CLAUSE_KIND, key: STANDING.clauseKey, registeredBy: REGISTRANT, contentURI: `ipfs://${STANDING.clauseKey}` }, 4n),
            rawLog("Registered", { kind: CLAUSE_KIND, key: WITHDRAWN.clauseKey, registeredBy: REGISTRANT, contentURI: `ipfs://${WITHDRAWN.clauseKey}` }, 5n),
            rawLog("Registered", { kind: CLAUSE_KIND, key: ALSO_STANDING.clauseKey, registeredBy: REGISTRANT, contentURI: `ipfs://${ALSO_STANDING.clauseKey}` }, 8n),
        ];
        const withdrawn = [
            rawLog("DepositWithdrawn", { kind: CLAUSE_KIND, key: WITHDRAWN.clauseKey, registeredBy: REGISTRANT, amount: 1n }, 6n),
            // A withdrawal under another kind at the standing clause's key withdraws no clause.
            rawLog("DepositWithdrawn", { kind: AGREEMENT_KIND, key: STANDING.clauseKey, registeredBy: REGISTRANT, amount: 1n }, 7n),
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
});
