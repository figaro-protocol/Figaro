/**
 * The `/data/explore` corpus reads each commit transaction's funding legs
 * from that transaction alone. No deployment record and no browser setting
 * names a coordinator here: anyone may deploy one, and the party's Permit2
 * signature binds the one it used.
 *
 * Two commits, each funded through a contract no list names:
 * - through HUB_A, which answers `permit2()` and `router()` from its own
 *   state: its leg is read, with the venue the transfers name;
 * - through HUB_B, which answers neither: its transaction is counted unread,
 *   never shown as a leg and never as no swap.
 * A party's transfer in another token to the contract that emitted the
 * commit is a bond, never a coordinator, and is not counted.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { encodeAbiParameters, encodeEventTopics, parseAbi, type Hex } from "viem";
import { orderCommittedLog, word } from "./__fixtures__/coreLogs";

const m = vi.hoisted(() => ({
    CORE: "0x1111111111111111111111111111111111111111",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    HUB_A: "0x00000000000000000000000000000000000a0a0a",
    HUB_B: "0x00000000000000000000000000000000000b0b0b",
    receipts: {} as Record<string, unknown[]>,
    logs: {} as Record<string, unknown[]>,
}));

const CLIENT = vi.hoisted(() => ({
    chain: { id: 31337 },
    // Only HUB_A states a Permit2 and a router. No token answers its metadata.
    readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
        if (address.toLowerCase() === "0x00000000000000000000000000000000000a0a0a") {
            if (functionName === "permit2") return "0x000000000022D473030F116dDEE9F6B43aC78BA3";
            if (functionName === "router") return "0x0000000000000000000000000000000000000e0e";
        }
        throw new Error("no answer");
    },
}));

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(() => CLIENT),
    scanClient: () => CLIENT,
    cachedGetLogs: async (_id: number, opts: { address: string; eventName: string }) =>
        opts.address === m.CORE ? (m.logs[opts.eventName] ?? []) : [],
    cachedGetReceiptLogs: async (_id: number, params: { transactionHash: string }) =>
        m.receipts[params.transactionHash.toLowerCase()] ?? [],
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: m.CORE, batchVerifier: m.VERIFIER } }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true }) }));
vi.mock("@/lib/registries/assemblyChoices", () => ({
    useAssemblyChoices: () => ({ read: { status: "present" as const, value: [] }, refetch: () => undefined }),
}));
vi.mock("@/lib/core/attestationIndexer", () => ({ getAllAttestationRecords: async () => [] }));

import { useGraphCorpus, type GraphCorpus } from "@/lib/data/graphCorpus";
import { venuePosture, venuePostureNote } from "@/lib/data/explorer";

const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER = "0x00000000000000000000000000000000000000a1" as const;
/** The process's token, as the fixture's `OrderCommitted` names it. */
const BOND = "0x00000000000000000000000000000000000000c1";
const INPUT = "0x00000000000000000000000000000000000000d1";
const VENUE = "0x0000000000000000000000000000000000000e0e";

const TRANSFER = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
function transfer(token: string, from: string, to: string, value: bigint, tx: Hex) {
    return {
        address: token,
        topics: encodeEventTopics({ abi: TRANSFER, eventName: "Transfer", args: { from: from as Hex, to: to as Hex } }) as Hex[],
        data: encodeAbiParameters([{ type: "uint256" }], [value]),
        blockNumber: 4n,
        logIndex: 0,
        transactionHash: tx,
        blockHash: word(4),
    };
}

const ORDER_A = word(0xa1);
const ORDER_B = word(0xb1);

async function readCorpus(): Promise<GraphCorpus> {
    const { result } = renderHook(() => useGraphCorpus());
    await waitFor(() => expect(result.current.status).toBe("present"));
    if (result.current.status !== "present") throw new Error("corpus not present");
    return result.current.value;
}

describe("/data/explore derives each commit's swap coordinator from its own transaction", () => {
    beforeEach(() => {
        m.logs = {
            OrderCommitted: [
                orderCommittedLog({ address: m.CORE, blockNumber: 4n, orderHash: ORDER_A, processId: word(0xe1), buyer: BUYER, seller: SELLER, payment: 7n }),
                orderCommittedLog({ address: m.CORE, blockNumber: 5n, orderHash: ORDER_B, processId: word(0xe2), buyer: BUYER, seller: SELLER, payment: 3n }),
            ],
        };
        // The fixture's transaction hash is its order hash.
        m.receipts = {
            [ORDER_A]: [
                transfer(INPUT, BUYER, m.HUB_A, 10n, ORDER_A),
                transfer(INPUT, m.HUB_A, VENUE, 10n, ORDER_A),
                transfer(BOND, VENUE, m.HUB_A, 14n, ORDER_A),
                transfer(BOND, m.HUB_A, BUYER, 14n, ORDER_A),
                transfer(BOND, BUYER, m.CORE, 14n, ORDER_A),
                // A pull in another token by the contract that emitted the commit.
                transfer(INPUT, SELLER, m.CORE, 2n, ORDER_A),
            ],
            [ORDER_B]: [
                transfer(INPUT, BUYER, m.HUB_B, 5n, ORDER_B),
                transfer(INPUT, m.HUB_B, VENUE, 5n, ORDER_B),
                transfer(BOND, m.HUB_B, BUYER, 6n, ORDER_B),
                transfer(BOND, BUYER, m.CORE, 6n, ORDER_B),
            ],
        };
    });

    it("reads the leg through a contract that answers as a coordinator, and counts the one that does not as unread", async () => {
        const corpus = await readCorpus();
        const legs = corpus.valueFlow.edges.filter((e) => e.basis === "composition-derived");
        expect(legs.map((e) => e.basis === "composition-derived" && [e.venue.toLowerCase(), e.tokenIn.toLowerCase(), e.tokenOut.toLowerCase(), e.legCount, e.volumeIn, e.volumeOut]))
            .toEqual([[VENUE, INPUT, BOND, 1, 10n, 14n]]);
        expect(corpus.fundingUnread).toEqual({ receipts: 0, transactions: 1 });
        const note = venuePostureNote(venuePosture(corpus.valueFlow.edges, corpus.fundingUnread));
        expect(note).toContain("1 swap leg read from the transfers in the commit receipts");
        expect(note).toContain("In 1 commit transaction a party's other token went to a contract that states no Permit2 and router, so those legs are unread here.");
    });
});
