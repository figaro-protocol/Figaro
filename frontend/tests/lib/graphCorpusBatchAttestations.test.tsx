/**
 * The `/data/explore` page counts attestations from both paths.
 * `AttestationCoordinator` emits `Attestation` for a direct attestation, and
 * `FigaroBatchVerifier` emits the same event for an attestation proved in a
 * batch (src/core/verifier/FigaroBatchVerifier.sol). The two share one topic
 * hash, so the emitting address is the only thing that tells them apart.
 *
 * The logs here are the bytes a node returns, read through the real
 * attestation reader (`getAllAttestationRecords`), the real corpus hook
 * (`useGraphCorpus`) and the real page (`DataExplorer`), on its attestation
 * layer. Three cases: logs at the verifier's address only, at the
 * coordinator's only, then at both. Each case asserts the count each place of
 * the page shows: the corpus line above every layer ("N attestations across M
 * clause families"), and the overlay layer's count and its row ("N
 * attestations · … · direct + batch resolutions").
 *
 * Then a batched process's attribution to its market: the verifier emits the
 * process's `OrderCommitted` and its buyer's attestation of the provenance
 * leaf, and the corpus and the page's market layer both put the process under
 * the process design that attestation's fingerprint names.
 *
 * Follows `graphCorpusBatchPath.test.tsx`, which holds the order events.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/noAnalyst";
import { COORDINATOR, CORE, VERIFIER } from "../support/parties";
import { act, render, screen, waitFor } from "@testing-library/react";
import { orderCommittedLog, word, type FixtureLog } from "./__fixtures__/coreLogs";
import { CONNECT_PROMPT } from "./__fixtures__/noWallet";
import { processDesignChoice, loadedDesign } from "../support/processDesignChoice";
import { ATTESTED_CLAUSE as CLAUSE, batchedAttestation as batched, cachedGetLogsMock, CLIENT, directAttestation as direct, provenanceAttestation } from "../support/graphCorpusNet";

const { NO_PROCESS_DESIGNS, PROCESS_DESIGNS, params } = vi.hoisted(() => ({
    NO_PROCESS_DESIGNS: { read: { status: "present" as const, value: [] as unknown[] }, refetch: () => undefined },
    PROCESS_DESIGNS: { current: null as unknown },
    params: { current: new URLSearchParams("view=overlays") },
}));

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER }, coordinator: () => COORDINATOR, batchVerifier: () => VERIFIER }));
// The gateway serves no content: every row stays a fingerprint, and the count
// is the count of events.
vi.mock("@/lib/core/witnessContent", () => ({ fetchWitnessContent: async () => null }));
vi.mock("@/lib/registries/processDesignChoices", () => ({ useProcessDesignChoices: () => PROCESS_DESIGNS.current ?? NO_PROCESS_DESIGNS }));
vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/data/explore", () => params.current));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => CLIENT }));

import { readCorpus } from "../support/readCorpus";
import { drawMarkets, overlayRows, processRowsForMarket } from "@/lib/data/explorer";
import { DataExplorer } from "@/components/data/DataExplorer";

/** Each address answers its own `Attestation` logs; every other read answers nothing. */
function emitters(byAddress: Readonly<Record<string, readonly FixtureLog[]>>) {
    cachedGetLogsMock.mockImplementation(async (_id: number, opts: { address: string; eventName: string }) =>
        opts.eventName === "Attestation" ? (byAddress[opts.address.toLowerCase()] ?? []) : [],
    );
}


/** The attestation layer as the page draws it: the corpus line, the layer's count, the family's row. */
async function renderAttestationLayer() {
    params.current = new URLSearchParams("view=overlays");
    render(<DataExplorer />);
    await waitFor(() => expect(screen.getByTestId("corpus-line")).toBeTruthy());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return {
        corpusLine: screen.getByTestId("corpus-line").textContent ?? "",
        overlayCount: screen.getByTestId("overlay-count").textContent ?? "",
        row: screen.queryByTestId(`overlay-row-${CLAUSE}`)?.textContent ?? null,
    };
}

const CASES = [
    {
        name: "logs at the verifier's address only",
        logs: { [VERIFIER]: [batched] },
        count: 1,
        universes: ["batch"],
        line: /1 attestation across 1 clause family/,
        rowText: /1 attestation · 1 process · 1 attester · batch resolution\b/,
    },
    {
        name: "logs at the coordinator's address only",
        logs: { [COORDINATOR]: [direct] },
        count: 1,
        universes: ["direct"],
        line: /1 attestation across 1 clause family/,
        rowText: /1 attestation · 1 process · 1 attester · direct resolution\b/,
    },
    {
        name: "logs at both addresses",
        logs: { [COORDINATOR]: [direct], [VERIFIER]: [batched] },
        count: 2,
        universes: ["direct", "batch"],
        line: /2 attestations across 1 clause family/,
        rowText: /2 attestations · 1 process · 1 attester · direct \+ batch resolutions/,
    },
] as const;

describe("/data/explore counts attestations from FigaroBatchVerifier and AttestationCoordinator", () => {
    beforeEach(() => {
        cachedGetLogsMock.mockReset();
        PROCESS_DESIGNS.current = null;
    });

    it.each(CASES)("$name — the corpus counts each event once, tagged with its path", async ({ logs, count, universes }) => {
        emitters(logs);
        const corpus = await readCorpus();
        expect(corpus.substance.total).toBe(count);
        const rows = overlayRows(corpus.overlays);
        expect(rows.map((r) => [r.clauseKey, r.entryCount])).toEqual([[CLAUSE, count]]);
        expect([...rows[0].universes].sort()).toEqual([...universes].sort());
    });

    it.each(CASES)("$name — the page's corpus line and attestation layer show the count", async ({ logs, line, rowText }) => {
        emitters(logs);
        const shown = await renderAttestationLayer();
        expect(shown.corpusLine).toMatch(line);
        expect(shown.overlayCount).toMatch(/^1 overlay in this corpus\.$/);
        expect(shown.row).toMatch(rowText);
        // No wallet is connected here: the counts are read and shown without one.
        expect(document.body.textContent ?? "").not.toMatch(CONNECT_PROMPT);
    });
});

/* A batched process attributed to its market. The buyer's attestation of the
 * agreement format's provenance leaf is emitted by FigaroBatchVerifier, beside
 * the batched `OrderCommitted`; its fingerprint is the provenance content
 * reference of an agreement of the one process design the registry read loaded. The
 * gateway serves no content, so the attribution is by that fingerprint alone. */
const MARKET = word(0x3a3);
const AGREEMENT = word(0x3b3);
const BATCHED_PROCESS = word(0xb7c);
const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER = "0x00000000000000000000000000000000000000a1" as const;
const MARKET_NAME = "A stranger's batched market";

const batchedCommit = orderCommittedLog({ address: VERIFIER, blockNumber: 4n, orderHash: word(0x0b7), processId: BATCHED_PROCESS, buyer: BUYER, seller: SELLER });
const batchedProvenance = provenanceAttestation({
    address: VERIFIER, blockNumber: 4n, orderHash: word(0x0b7), processId: BATCHED_PROCESS, attester: BUYER,
    agreementHash: AGREEMENT, processDesignHash: MARKET,
});

/** The registry read answers one loaded process design whose one agreement is AGREEMENT. */
function oneLoadedProcessDesign() {
    PROCESS_DESIGNS.current = {
        read: {
            status: "present" as const,
            value: [processDesignChoice({ processDesignHash: MARKET, name: MARKET_NAME, hydratedProcessDesign: loadedDesign(AGREEMENT, [{ id: "agreement-0" }]) })],
        },
        refetch: () => undefined,
    };
}

/** The verifier answers the batched commit and the batched provenance attestation; nothing else answers. */
function verifierEmitsTheBatchedTrade() {
    cachedGetLogsMock.mockImplementation(async (_id: number, opts: { address: string; eventName: string }) => {
        if (opts.address.toLowerCase() !== VERIFIER) return [];
        if (opts.eventName === "OrderCommitted") return [batchedCommit];
        if (opts.eventName === "Attestation") return [batchedProvenance];
        return [];
    });
}

describe("/data/explore attributes a batched process to its market through the verifier's provenance attestation", () => {
    beforeEach(() => {
        cachedGetLogsMock.mockReset();
        oneLoadedProcessDesign();
        verifierEmitsTheBatchedTrade();
    });

    it("the corpus attributes the batched process to the process design its provenance fingerprint names", async () => {
        const corpus = await readCorpus();
        expect(corpus.attributionByProcess.get(BATCHED_PROCESS.toLowerCase())).toBe(MARKET.toLowerCase());
        expect(drawMarkets(corpus.process, corpus.attributionByProcess, "design").shape.unattributedProcessCount).toBe(0);
        expect(processRowsForMarket(corpus.process, corpus.attributionByProcess, MARKET).map((r) => r.processId)).toEqual([BATCHED_PROCESS]);
        expect(processRowsForMarket(corpus.process, corpus.attributionByProcess, null)).toEqual([]);
    });

    it("the market layer renders the batched trade under its market's name", async () => {
        params.current = new URLSearchParams("view=market");
        render(<DataExplorer />);
        await waitFor(() => expect(screen.getByTestId("market-count").textContent).toMatch(/^1 market attributed\.$/));
        const page = document.body.textContent ?? "";
        expect(page).toContain(MARKET_NAME);
        expect(page).toMatch(/1 process · 1 order · 1 distinct buyer→seller pair/);
        expect(screen.queryByTestId("market-unattributed")).toBeNull();
        expect(screen.getByTestId(`process-row-${BATCHED_PROCESS.toLowerCase()}`)).toBeTruthy();
        expect(page).not.toMatch(CONNECT_PROMPT);
    });
});
