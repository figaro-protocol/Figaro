/**
 * The explorer's corpus reads the process designs through the real
 * `useAssemblyChoices`: the registry's published designs, each hydrated from
 * its pinned document. The corpus waits for every design still loading, so
 * the first corpus a page draws already carries the design a process is
 * linked to; a design whose document no gateway served is left out, and the
 * corpus still lands.
 *
 * The chain is the bytes a node returns (`OrderCommitted` at the Core, the
 * buyer's provenance `Attestation` at the coordinator), read through the real
 * order reader. The registry's event scan and the document fetch are the
 * seams answered here: the scan lists two designs, and the fetch answers one
 * with its hydrated document, when the test releases it, and refuses the other.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { PROVENANCE_LEAF_KEY, provenanceContentRef } from "@figaro-protocol/sdk";
import { attestationLog, orderCommittedLog, word } from "./__fixtures__/coreLogs";

const { cachedGetLogsMock, fetchHydratedMock, CORE, COORDINATOR, VERIFIER, COUNTER, CLIENT, SPECS, PUBLISHED } = vi.hoisted(() => {
    const at = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as `0x${string}`;
    return {
        cachedGetLogsMock: vi.fn(),
        fetchHydratedMock: vi.fn(),
        CORE: "0x1111111111111111111111111111111111111111",
        COORDINATOR: "0x3333333333333333333333333333333333333333",
        VERIFIER: "0x2222222222222222222222222222222222222222",
        COUNTER: "0x4444444444444444444444444444444444444444",
        CLIENT: { chain: { id: 31337 }, readContract: async () => { throw new Error("no token"); } },
        SPECS: { version: 0, loaded: true },
        // One stable answer of the registry's scan: two published designs.
        PUBLISHED: {
            read: {
                status: "present" as const,
                value: [
                    { slug: "relay", registeredBy: "0x00000000000000000000000000000000000000d1" as `0x${string}`, processDesignHash: at(0xa55), contentURI: "ipfs://bafyrelay", blockNumber: 1n, stakeWithdrawn: false },
                    { slug: "unserved", registeredBy: "0x00000000000000000000000000000000000000d2" as `0x${string}`, processDesignHash: at(0xb55), contentURI: "ipfs://bafyunserved", blockNumber: 2n, stakeWithdrawn: false },
                ],
            },
            refetch: () => undefined,
        },
    };
});

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(() => CLIENT),
    scanClient: () => CLIENT,
    cachedGetLogs: (...args: unknown[]) => cachedGetLogsMock(...args),
    cachedGetContractEvents: async () => [],
    cachedGetReceiptLogs: vi.fn(),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER }, coordinator: () => COORDINATOR, batchVerifier: () => VERIFIER }));
vi.mock("@/lib/rewards/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/rewards/contracts")>()),
    getUsageCounter: () => COUNTER,
}));
vi.mock("@/lib/composability/contracts", () => ({ getWitnessSwapAndCommitCoordinator: () => null }));
vi.mock("@/lib/core/witnessContent", () => ({ fetchWitnessContent: async () => null }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => SPECS }));
vi.mock("@/lib/registries/useProcessRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useProcessRegistry")>()),
    usePublishedAssemblies: () => PUBLISHED,
    fetchHydratedAssembly: (...args: unknown[]) => fetchHydratedMock(...args),
    getAssemblyLoadError: () => undefined,
}));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => CLIENT }));

import { useGraphCorpus, type GraphCorpus } from "@/lib/data/graphCorpus";

const [SERVED, UNSERVED] = PUBLISHED.read.value.map((e) => e.processDesignHash);
const AGREEMENT = word(0xa6e);
const PROCESS = word(0xf00);
const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER = "0x00000000000000000000000000000000000000a1" as const;
const [R, A] = [word(0x01), word(0x02)];

/** The served design's hydrated document: "a" follows "r". */
const HYDRATED = {
    assembly: {
        name: "Relay",
        agreements: [
            { id: "r", agreementHash: AGREEMENT, clauses: {}, follows: [] },
            { id: "a", agreementHash: AGREEMENT, clauses: {}, follows: ["r"] },
        ],
    },
    agreements: { [AGREEMENT]: { clauses: {} } },
};

describe("/data/explore — the corpus reads the published designs through useAssemblyChoices", () => {
    let release: () => void;

    beforeEach(() => {
        const served = new Promise<typeof HYDRATED>((resolve) => { release = () => resolve(HYDRATED); });
        fetchHydratedMock.mockReset().mockImplementation(async (_uri: string, hash: string) => {
            if (hash === SERVED) return served;
            throw new Error("no gateway answered");
        });
        const commits = [R, A].map((orderHash, i) => orderCommittedLog({
            address: CORE, blockNumber: BigInt(2 + i), orderHash, processId: PROCESS, buyer: BUYER, seller: SELLER,
            payment: 10n, runningTotal: [10n, 20n][i],
        }));
        const provenance = attestationLog({
            address: COORDINATOR, blockNumber: 5n, orderHash: R, processId: PROCESS, attester: BUYER,
            clauseId: PROVENANCE_LEAF_KEY, contentRef: provenanceContentRef(AGREEMENT, SERVED),
        });
        cachedGetLogsMock.mockReset().mockImplementation(async (_id: number, opts: { address: string; eventName: string }) => {
            if (opts.address.toLowerCase() === CORE && opts.eventName === "OrderCommitted") return commits;
            if (opts.address.toLowerCase() === COORDINATOR && opts.eventName === "Attestation") return [provenance];
            return [];
        });
    });

    it("the corpus stays pending while a design loads, and its first answer links the process to the served design", async () => {
        const answers: GraphCorpus[] = [];
        const { result } = renderHook(() => {
            const read = useGraphCorpus();
            if (read.status === "present" && !answers.includes(read.value)) answers.push(read.value);
            return read;
        });
        await waitFor(() => expect(fetchHydratedMock).toHaveBeenCalledTimes(2));
        expect(result.current.status).toBe("pending");
        expect(answers).toEqual([]);

        await act(async () => { release(); });
        await waitFor(() => expect(result.current.status).toBe("present"));
        expect(answers[0].designByProcess.get(PROCESS.toLowerCase())).toEqual({
            processDesignHash: SERVED,
            entries: [{ id: "r", follows: [] }, { id: "a", follows: ["r"] }],
        });
        expect(fetchHydratedMock).toHaveBeenCalledWith("ipfs://bafyrelay", SERVED);
    });

    it("a design whose document no gateway served is left out, and the corpus lands without it", async () => {
        const { result } = renderHook(() => useGraphCorpus());
        await act(async () => { release(); });
        await waitFor(() => expect(result.current.status).toBe("present"));
        if (result.current.status !== "present") throw new Error("corpus not present");
        const linked = [...result.current.value.designByProcess.values()].map((d) => d.processDesignHash);
        expect(linked).toEqual([SERVED]);
        expect(linked).not.toContain(UNSERVED);
        expect(result.current.value.process.processes.get(PROCESS)?.orders.size).toBe(2);
    });
});
