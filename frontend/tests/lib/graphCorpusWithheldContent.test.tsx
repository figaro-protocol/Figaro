/**
 * The `/data/explore` page draws what the chain holds before the gateway has
 * answered for any attestation's content.
 *
 * Content a party withheld is never pinned, so the gateway answers for it only
 * at its own miss deadline (Kubo: 30 s), and several such misses hold every
 * connection a browser allows one host. The corpus read used to wait for all
 * of them before it drew anything, so the page showed its loading line for a
 * minute or more on a chain with withheld content.
 *
 * Here the gateway answers nothing until the test releases it. The corpus line
 * must show the chain's counts while the content is still being recovered, and
 * then the recovered count once the gateway has answered. Reverting the read to
 * one projection after recovery fails the first assertion.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { attestationLog, word } from "./__fixtures__/coreLogs";

const { cachedGetLogsMock, gateway, CORE, COORDINATOR, VERIFIER, CLIENT, NO_ASSEMBLIES, SPECS, params } = vi.hoisted(() => ({
    cachedGetLogsMock: vi.fn(),
    gateway: { release: null as null | (() => void), asked: 0 },
    CORE: "0x1111111111111111111111111111111111111111",
    COORDINATOR: "0x3333333333333333333333333333333333333333",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    CLIENT: { chain: { id: 31337 }, readContract: async () => { throw new Error("no token"); } },
    NO_ASSEMBLIES: { read: { status: "present" as const, value: [] as unknown[] }, refetch: () => undefined },
    SPECS: { version: 0, loaded: true },
    params: { current: new URLSearchParams("view=overlays") },
}));

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(() => CLIENT),
    scanClient: () => CLIENT,
    cachedGetLogs: (...args: unknown[]) => cachedGetLogsMock(...args),
    cachedGetReceiptLogs: vi.fn(),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER }, coordinator: () => COORDINATOR, batchVerifier: () => VERIFIER }));
vi.mock("@/lib/composability/contracts", () => ({
    getWitnessSwapAndCommitCoordinator: () => null,
}));
// The gateway holds every read open until the test releases it, then answers
// absence: the content was withheld.
vi.mock("@/lib/core/witnessContent", () => ({
    fetchWitnessContent: () => {
        gateway.asked += 1;
        return new Promise((resolve) => {
            const previous = gateway.release;
            gateway.release = () => {
                previous?.();
                resolve(null);
            };
        });
    },
}));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => SPECS }));
vi.mock("@/lib/registries/assemblyChoices", () => ({ useAssemblyChoices: () => NO_ASSEMBLIES }));
vi.mock("@/lib/data/analystEndpoint", () => ({ getAnalystUrl: () => null, readAnalystStatus: async () => null, askAnalyst: async () => null }));
vi.mock("next/navigation", () => ({
    useSearchParams: () => params.current,
    useRouter: () => ({ push: () => undefined, replace: () => undefined }),
    usePathname: () => "/data/explore",
}));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => CLIENT }));

import { DataExplorer } from "@/components/data/DataExplorer";

const PROCESS = word(0xa7);
const CLAUSE = word(0xc1a);
const ATTESTER = "0x00000000000000000000000000000000000000a1" as const;
const withheldA = attestationLog({ address: COORDINATOR, blockNumber: 6n, orderHash: word(0x0d1), processId: PROCESS, attester: ATTESTER, clauseId: CLAUSE, contentRef: word(0xd1) });
const withheldB = attestationLog({ address: VERIFIER, blockNumber: 8n, orderHash: word(0x0b1), processId: PROCESS, attester: ATTESTER, clauseId: CLAUSE, stage: 1, contentRef: word(0xba) });

describe("/data/explore draws the chain's graphs before the gateway answers for withheld content", () => {
    beforeEach(() => {
        cachedGetLogsMock.mockReset();
        gateway.release = null;
        gateway.asked = 0;
        cachedGetLogsMock.mockImplementation(async (_id: number, opts: { address: string; eventName: string }) => {
            if (opts.eventName !== "Attestation") return [];
            const address = opts.address.toLowerCase();
            if (address === COORDINATOR) return [withheldA];
            if (address === VERIFIER) return [withheldB];
            return [];
        });
    });

    it("shows the corpus line while every content read is still open, then the recovered count", async () => {
        render(<DataExplorer />);

        // Every content read is open, and the chain's counts are already drawn.
        await waitFor(() => expect(gateway.asked).toBe(2));
        const drawn = await screen.findByTestId("corpus-line");
        expect(drawn.textContent).toMatch(/2 attestations across 1 clause family/);
        expect(drawn.textContent).toMatch(/recovering the substance of the 2 most recent…/);
        expect(screen.queryByTestId("corpus-loading")).toBeNull();
        expect(screen.getByTestId(`overlay-row-${CLAUSE}`).textContent).toMatch(/2 attestations · 1 process/);

        // The gateway answers absence for both: the line states what was recovered.
        await act(async () => {
            gateway.release?.();
            await new Promise((r) => setTimeout(r, 0));
        });
        await waitFor(() => expect(screen.getByTestId("corpus-line").textContent).toMatch(/substance recovered for 0 of the 2 most recent\./));
        expect(screen.getByTestId("corpus-line").textContent).toMatch(/2 attestations across 1 clause family/);
    });
});
