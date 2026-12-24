/**
 * A reader that only displays events, and has already rendered them, reads
 * again when a disagreement is found later, by any read of the page, and that
 * read fails, so rows a later comparison put in doubt leave the screen. A
 * reader whose rows a party acts on keeps them.
 *
 * Proves: `useWalletProcessIds` shows the wallet's process; a read made later
 * for a party's own act, which never fails, finds in the background that the
 * wallet's service holds an `OrderCommitted` the page's endpoint lacks; the
 * display list then reads as failed, not empty; the same hook marked for a party's own act keeps
 * its list. Does not prove: the failed-read line each page draws for its own
 * reader.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { orderCommittedLog, selectorOf, word } from "./__fixtures__/coreLogs";

const { CORE, VERIFIER, LATEST, service } = vi.hoisted(() => {
    const LATEST = 1_500n;
    const service = (logs: () => unknown[], selector: () => (e: unknown) => string, chain: () => number) => ({
        transport: { key: "http", url: "https://scan.example/rpc" },
        getBlockNumber: async () => LATEST,
        getBlock: async () => ({ number: LATEST }),
        getChainId: async () => chain(),
        getLogs: async (params: { address: string; event?: unknown; fromBlock: bigint; toBlock: bigint }) =>
            (logs() as { address: string; blockNumber: bigint; topics: string[] }[]).filter((l) =>
                l.address.toLowerCase() === params.address.toLowerCase()
                && l.blockNumber >= params.fromBlock && l.blockNumber <= params.toBlock
                && (!params.event || l.topics[0] === selector()(params.event))),
    });
    return {
        CORE: "0x1111111111111111111111111111111111111d01",
        VERIFIER: "0x2222222222222222222222222222222222222d02",
        LATEST,
        service,
    };
});

const state = vi.hoisted(() => ({ page: [] as unknown[], second: [] as unknown[], chain: 0, selector: (_e: unknown): string => "" }));

vi.mock("@/lib/shared/publicClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/publicClient")>()),
    publicClient: service(() => state.page, () => state.selector, () => state.chain),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER } }));
vi.mock("wagmi", () => ({ useChainId: () => state.chain }));
// The live watcher is `orderEventWatch.test.tsx`'s; here only the history read runs.
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => undefined }));

import { useWalletProcessIds } from "@/hooks/useWalletProcessIds";
import { getCoreEvents } from "@/lib/core/indexer";
import { setSecondHistoryReader, type SecondHistoryReaderClient } from "@/lib/core/eventCache";
import { activeChain } from "@/lib/shared/chains";
import { presentValue } from "@/lib/shared/networkRead";

state.chain = activeChain.id;
state.selector = selectorOf;
const buyer = "0x00000000000000000000000000000000000000b1" as const;
const seller = "0x00000000000000000000000000000000000000a1" as const;
const kept = orderCommittedLog({ address: CORE, blockNumber: 400n, orderHash: word(0x40), processId: word(0x41), buyer, seller });
const dropped = orderCommittedLog({ address: CORE, blockNumber: 200n, orderHash: word(0x20), processId: word(0x21), buyer, seller });

afterEach(() => setSecondHistoryReader(null));

describe("a display reader already rendered, when a disagreement is found later", () => {
    it("reads again and fails; the same reader marked for a party's own act keeps its rows", async () => {
        state.page = [kept];
        state.second = [dropped, kept];
        const display = renderHook(() => useWalletProcessIds(buyer));
        const act = renderHook(() => useWalletProcessIds(buyer, { ownAct: true }));
        await waitFor(() => expect(presentValue(display.result.current)).toHaveLength(1));
        await waitFor(() => expect(presentValue(act.result.current)).toHaveLength(1));

        // The wallet connects; a read for a party's own act runs the comparison
        // in the background and never fails.
        setSecondHistoryReader({
            id: "wallet",
            client: service(() => state.second, () => state.selector, () => state.chain) as unknown as SecondHistoryReaderClient,
        });
        await expect(getCoreEvents(activeChain.id, { ownAct: true })).resolves.toBeTruthy();

        // The display read is failed, never an empty list.
        await waitFor(() => expect(display.result.current.status).toBe("failed"));
        expect(presentValue(act.result.current)).toHaveLength(1);
    });
});
