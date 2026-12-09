/**
 * The event cache's second reading: the connected wallet's own service reads
 * the history the page's endpoint read, and the SDK's pure check
 * (`checkEndpointLogAgreement`) compares the two.
 *
 * Proves: where the page's endpoint answers a range empty that the wallet's service
 * fills, a read of that entry fails (`readNetwork` gives `failed`), the
 * disagreement names the missing log's key, and the page is told of it;
 * a read made for a party's own act still returns the endpoint's rows and
 * never the wallet's service's, and is compared all the same, so the page is
 * told of a disagreement it finds; after the chain behind the page's endpoint
 * resets, the range is compared again from the deployment block; a wallet's service that cannot answer leaves the read present
 * and nothing is said; two services that agree leave the read present; with
 * no wallet's service nothing is compared; a log both services place alike with other
 * contents is a disagreement; a wallet's service that answers for another chain is no
 * second reading; a log the wallet's service holds above the block the page's endpoint calls
 * finalized is not compared. Does not prove: what a real wallet's service
 * returns, or how a page renders the failed read (`RpcBanner.test.tsx`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/shared/publicClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/publicClient")>()),
    get publicClient() {
        return page.client;
    },
}));

import {
    cachedGetLogs,
    historyRead,
    historyDisagreements,
    subscribeHistoryDisagreements,
    setSecondHistoryReader,
    HistoryDisagreementError,
    type SecondHistoryReaderClient,
} from "@/lib/core/eventCache";
import { readNetwork } from "@/lib/shared/networkRead";

const event = { type: "event", name: "E", inputs: [] };
const HEAD = 100n;
/** The chain every test reads; each test's own cache entry is its contract. */
const CHAIN = 9100;

/** A service that answers the logs at `blocks` for one contract, finalized
 *  at `finalized` (the head unless named), for chain `chain`; `throws` makes
 *  its log reads fail; `data` is what each log says. */
function service(
    address: `0x${string}`,
    blocks: bigint[],
    opts: { url?: string; throws?: boolean; chain?: number; finalized?: bigint; data?: `0x${string}` } = {},
) {
    return {
        transport: { key: "http", url: opts.url ?? "https://scan.example/rpc" },
        getBlockNumber: async () => HEAD,
        getBlock: async () => ({ number: opts.finalized ?? HEAD }),
        getChainId: async () => opts.chain ?? 0,
        getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
            if (opts.throws) throw new Error("pruned history");
            return blocks
                .filter((b) => b >= fromBlock && b <= toBlock)
                .map((b) => ({ address, blockNumber: b, transactionHash: `0x${b.toString(16)}`, logIndex: 0, data: opts.data ?? "0x" }));
        },
    };
}

let n = 0;
/** A fresh contract per test, so no test resumes another's cache entry. */
const contract = (): `0x${string}` => `0x${(0xa000 + ++n).toString(16).padStart(40, "0")}`;

afterEach(() => setSecondHistoryReader(null));

describe("the second reading", () => {
    it("fails the read where the endpoint drops a log the wallet's service holds, and names that log", async () => {
        const address = contract();
        page.client = service(address, [20n, 30n]);
        setSecondHistoryReader({ id: "wallet", client: service(address, [10n, 20n, 30n], { chain: CHAIN }) as unknown as SecondHistoryReaderClient });
        const read = await readNetwork("test", async () => cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead()));
        expect(read.status).toBe("failed");
        await expect(cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead())).rejects.toBeInstanceOf(HistoryDisagreementError);
        const [found] = historyDisagreements();
        expect(found.contract).toBe(address);
        expect(found.report.verdict).toBe("diverge");
        expect(found.report.disputedKeys).toHaveLength(1);
        expect(found.report.disputedKeys[0]).toMatch(/^10:undefined:0xa:0:/);
    });

    it("gives a party's own act the endpoint's rows and still compares them, telling the page of a disagreement", async () => {
        const address = contract();
        page.client = service(address, [20n, 30n]);
        setSecondHistoryReader({ id: "wallet", client: service(address, [10n, 20n, 30n], { chain: CHAIN }) as unknown as SecondHistoryReaderClient });
        let told = 0;
        const stop = subscribeHistoryDisagreements(() => { told += 1; });
        try {
            const rows = await cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead({ ownAct: true }));
            expect(rows.map((l) => l.blockNumber)).toEqual([20n, 30n]);
            await vi.waitFor(() => expect(historyDisagreements()).toHaveLength(1));
            expect(told).toBe(1);
            expect(historyDisagreements()[0].contract).toBe(address);
            // The same act read again still gets the endpoint's rows.
            const again = await cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead({ ownAct: true }));
            expect(again.map((l) => l.blockNumber)).toEqual([20n, 30n]);
            // A display read of the same entry fails.
            await expect(cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead())).rejects.toBeInstanceOf(HistoryDisagreementError);
        } finally {
            stop();
        }
    });

    it("compares again from the deployment block after the chain behind the page's endpoint resets", async () => {
        const address = contract();
        // A chain whose head and logs each step of the test sets.
        const chain = { head: 100n, page: [20n] as bigint[], second: [20n] as bigint[], secondThrows: false };
        const at = (which: "page" | "second") => ({
            transport: { key: "http", url: `https://${which}.example/rpc` },
            getBlockNumber: async () => chain.head,
            getBlock: async () => ({ number: chain.head }),
            getChainId: async () => CHAIN,
            getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
                if (which === "second" && chain.secondThrows) throw new Error("pruned history");
                return chain[which]
                    .filter((b) => b >= fromBlock && b <= toBlock)
                    .map((b) => ({ address, blockNumber: b, transactionHash: `0x${b.toString(16)}`, logIndex: 0, data: "0x" }));
            },
        });
        page.client = at("page");
        setSecondHistoryReader({ id: "wallet", client: at("second") as unknown as SecondHistoryReaderClient });
        // The two agree up to block 100, and that range is marked compared.
        await expect(cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead())).resolves.toHaveLength(1);
        // The chain restarts at block 40; the second service cannot answer then.
        chain.head = 40n;
        chain.secondThrows = true;
        await expect(cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead())).resolves.toHaveLength(1);
        // It grows past the old mark, and the second service holds a log
        // below that mark which the page's endpoint lacks.
        chain.head = 120n;
        chain.secondThrows = false;
        chain.second = [10n, 20n];
        const read = await readNetwork("test", async () => cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead()));
        expect(read.status).toBe("failed");
        expect(historyDisagreements()).toHaveLength(1);
    });

    it("leaves the read present, and says nothing, when the wallet's service cannot answer", async () => {
        const address = contract();
        page.client = service(address, [20n, 30n]);
        setSecondHistoryReader({ id: "wallet", client: service(address, [], { throws: true, chain: CHAIN }) as unknown as SecondHistoryReaderClient });
        const read = await readNetwork("test", async () => cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead()));
        expect(read.status).toBe("present");
        expect(historyDisagreements()).toEqual([]);
    });

    it("leaves the read present when the two agree", async () => {
        const address = contract();
        page.client = service(address, [10n, 20n, 30n]);
        setSecondHistoryReader({ id: "wallet", client: service(address, [10n, 20n, 30n], { chain: CHAIN }) as unknown as SecondHistoryReaderClient });
        const read = await readNetwork("test", async () => cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead()));
        expect(read.status).toBe("present");
        expect(historyDisagreements()).toEqual([]);
    });

    it("compares nothing with no second reading: the endpoint's rows are the read", async () => {
        const address = contract();
        page.client = service(address, [20n, 30n]);
        const rows = await cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead());
        expect(rows.map((l) => l.blockNumber)).toEqual([20n, 30n]);
        expect(historyDisagreements()).toEqual([]);
    });

    it("fails the read where the two place a log alike and give it other contents", async () => {
        const address = contract();
        page.client = service(address, [20n], { data: "0x01" });
        setSecondHistoryReader({ id: "wallet", client: service(address, [20n], { chain: CHAIN, data: "0x02" }) as unknown as SecondHistoryReaderClient });
        const read = await readNetwork("test", async () => cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead()));
        expect(read.status).toBe("failed");
        expect(historyDisagreements()).toHaveLength(1);
    });

    it("takes no reading from a wallet that answers for another chain", async () => {
        const address = contract();
        page.client = service(address, [20n, 30n]);
        setSecondHistoryReader({ id: "wallet", client: service(address, [10n, 20n, 30n], { chain: CHAIN + 1 }) as unknown as SecondHistoryReaderClient });
        const read = await readNetwork("test", async () => cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead()));
        expect(read.status).toBe("present");
        expect(historyDisagreements()).toEqual([]);
    });

    it("compares only up to the block the page's endpoint calls finalized", async () => {
        const address = contract();
        page.client = service(address, [20n], { finalized: 50n });
        setSecondHistoryReader({ id: "wallet", client: service(address, [20n, 60n], { chain: CHAIN }) as unknown as SecondHistoryReaderClient });
        const read = await readNetwork("test", async () => cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead()));
        expect(read.status).toBe("present");
        expect(historyDisagreements()).toEqual([]);
    });

    it("forgets a disagreement when the wallet goes, so the read is present again", async () => {
        const address = contract();
        page.client = service(address, [20n, 30n]);
        setSecondHistoryReader({ id: "wallet", client: service(address, [10n, 20n, 30n], { chain: CHAIN }) as unknown as SecondHistoryReaderClient });
        await expect(cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead())).rejects.toBeInstanceOf(HistoryDisagreementError);
        setSecondHistoryReader(null);
        expect(historyDisagreements()).toEqual([]);
        await expect(cachedGetLogs(CHAIN, { address, event, eventName: "E" }, await historyRead())).resolves.toHaveLength(2);
    });
});
