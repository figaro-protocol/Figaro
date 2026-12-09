/**
 * The reclaim gate fails closed on a disagreement. Whether a stake may be
 * reclaimed is decided from the order events, and the chain never checks it
 * again: a reclaim opened on an `OrderCommitted` the page's endpoint dropped
 * would end the registration for good. So the gate's read is compared with
 * the connected wallet's service and fails where the two disagree.
 *
 * Proves: where the wallet's service holds an `OrderCommitted` the page's
 * endpoint lacks, the gate is `failed`, and no reclaim is open; where the two
 * agree, the gate is `present`. Does not prove: the line the page shows beside
 * the failed gate (`HistoryDisagreementNotice.test.tsx`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { orderCommittedLog, selectorOf, word, type FixtureLog } from "./__fixtures__/coreLogs";

const { CORE, VERIFIER, LATEST, service } = vi.hoisted(() => {
    const LATEST = 1_500n;
    /** A service that answers `logs` for every contract and event, finalized at its head. */
    const service = (logs: () => { all: unknown[]; selector: (e: unknown) => string }, chain: () => number) => ({
        transport: { key: "http", url: "https://scan.example/rpc" },
        getBlockNumber: async () => LATEST,
        getBlock: async () => ({ number: LATEST }),
        getChainId: async () => chain(),
        getLogs: async (params: { address: string; event?: unknown; fromBlock: bigint; toBlock: bigint }) => {
            const { all, selector } = logs();
            return (all as { address: string; blockNumber: bigint; topics: string[] }[]).filter((l) =>
                l.address.toLowerCase() === params.address.toLowerCase()
                && l.blockNumber >= params.fromBlock && l.blockNumber <= params.toBlock
                && (!params.event || l.topics[0] === selector(params.event)));
        },
    });
    return {
        CORE: "0x1111111111111111111111111111111111111e01",
        VERIFIER: "0x2222222222222222222222222222222222222e02",
        LATEST,
        service,
    };
});

const state = vi.hoisted(() => ({ page: [] as unknown[], second: [] as unknown[], chain: 0 }));

vi.mock("@/lib/shared/publicClient", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/publicClient")>();
    return {
        ...actual,
        publicClient: service(() => ({ all: state.page, selector: selectorOf }), () => state.chain),
    };
});
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER } }));
// No order here was handed to this wallet, so no body is read; each counts unverified.
vi.mock("@/lib/core/agreementFetch", () => ({ witnessedAgreementUri: () => null, fetchAgreement: async () => null }));

import { useWithdrawGate } from "@/lib/registries/withdrawGate";
import { setSecondHistoryReader, type SecondHistoryReaderClient } from "@/lib/core/eventCache";
import { activeChain } from "@/lib/shared/chains";

state.chain = activeChain.id;
const buyer = "0x00000000000000000000000000000000000000b1" as const;
const seller = "0x00000000000000000000000000000000000000a1" as const;
const kept: FixtureLog = orderCommittedLog({ address: CORE, blockNumber: 400n, orderHash: word(0x40), processId: word(0x41), buyer, seller });
const dropped: FixtureLog = orderCommittedLog({ address: CORE, blockNumber: 200n, orderHash: word(0x20), processId: word(0x21), buyer, seller });

const second = () => service(() => ({ all: state.second, selector: selectorOf }), () => state.chain) as unknown as SecondHistoryReaderClient;

afterEach(() => setSecondHistoryReader(null));

describe("useWithdrawGate, compared with the wallet's service", () => {
    it("is present where the two agree", async () => {
        state.page = [kept];
        state.second = [kept];
        setSecondHistoryReader({ id: "wallet-agrees", client: second() });
        const { result } = renderHook(() => useWithdrawGate({ kind: "clause", clauseKey: `0x${"ab".repeat(32)}` }));
        await waitFor(() => expect(result.current.gate.status).toBe("present"));
    });

    it("fails where the wallet's service holds an OrderCommitted the page's endpoint lacks", async () => {
        state.page = [kept];
        state.second = [dropped, kept];
        setSecondHistoryReader({ id: "wallet-holds-more", client: second() });
        const { result } = renderHook(() => useWithdrawGate({ kind: "clause", clauseKey: `0x${"cd".repeat(32)}` }));
        await waitFor(() => expect(result.current.gate.status).toBe("failed"));
    });
});
