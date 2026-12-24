/**
 * A process a route made: the one timeline carries the route's rows beside
 * the Core's and the coordinator's, in block order, and names the route.
 *
 * Proves: `buildProcessTimeline` reads the route found from the direct
 * commit's receipt, through the same scan as every other row.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeEventLog, encodeEventTopics, type Hex } from "viem";
import { EV_ORDER_COMMITTED, ROUTE_DEPOSITS_ABI, computeOrderHash, type Commitment } from "@figaro-protocol/sdk";
import { attestationLog, orderCommittedLog, word, type FixtureLog } from "./__fixtures__/coreLogs";
import { activeChain } from "@/lib/shared/chains";

const { cachedMock, CORE, COORD, ROUTE } = vi.hoisted(() => ({
    cachedMock: vi.fn(),
    CORE: "0x3333333333333333333333333333333333333333",
    COORD: "0x1111111111111111111111111111111111111111",
    ROUTE: "0x4444444444444444444444444444444444444444",
}));

vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    ...(await import("../support/historyViewMock")).historyViewMock(() => client()),
    cachedGetContractEvents: (...a: unknown[]) => cachedMock(...a),
    deploymentBlock: () => 0n,
    scanClient: () => client(),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: "" }, coordinator: () => COORD, batchVerifier: () => null }));
vi.mock("@/lib/composability/contracts", () => ({ getRouteDeposits: () => ROUTE }));
vi.mock("@/lib/shared/clauseSpecSource", () => ({
    describeAttestation: () => ({ clauseTitle: "Clause", eventLabel: "Stage" }),
}));

import { buildProcessTimeline } from "@/lib/data/audit/processTimeline";

const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER = "0x00000000000000000000000000000000000000a1" as const;
const TOKEN = "0x00000000000000000000000000000000000000c1" as const;
const ID = word(0x1d);
const TX = word(0x7a);
const PROCESS = word(0xab);

const order: Commitment = {
    processId: word(0), buyer: BUYER, seller: SELLER, token: TOKEN,
    payment: 5_000_000n, runningTotal: 5_000_000n, checkoutHash: word(0xc0), salt: 7n, commitDeadline: 99n,
};
const ORDER = computeOrderHash(order, activeChain.id, CORE as Hex);

const encodedCommit = { ...orderCommittedLog({ address: CORE as Hex, blockNumber: 9n, orderHash: ORDER, processId: PROCESS, buyer: BUYER, seller: SELLER, payment: 5_000_000n }), transactionHash: TX };
const commit: FixtureLog = {
    ...encodedCommit,
    args: decodeEventLog({ abi: [EV_ORDER_COMMITTED], topics: encodedCommit.topics as [Hex, ...Hex[]], data: encodedCommit.data as Hex }).args as unknown as Record<string, unknown>,
};
const attested = attestationLog({ address: COORD as Hex, blockNumber: 12n, orderHash: ORDER, processId: PROCESS, attester: SELLER, clauseId: word(0xc1a), stage: 1, contentRef: word(0xba) });

const routeLog = (blockNumber: bigint, args: Record<string, unknown>) => ({ blockNumber, transactionHash: TX, args });
const ROUTE_LOGS: Record<string, unknown[]> = {
    OrderMade: [routeLog(5n, { id: ID, p: 0n, o: 0n, c: order })],
    HandedIn: [routeLog(6n, { id: ID, p: 0n, o: 0n, party: BUYER })],
    ProcessCommitted: [routeLog(9n, { id: ID, p: 0n })],
};

function client() {
    return {
        getChainId: async () => activeChain.id,
        getBlock: async () => ({ timestamp: 1n }),
        readContract: vi.fn(async () => 6),
        getTransaction: async () => ({ from: BUYER, to: ROUTE, input: "0x" }),
        getTransactionReceipt: async () => ({
            logs: [{
                address: ROUTE,
                topics: encodeEventTopics({ abi: ROUTE_DEPOSITS_ABI, eventName: "ProcessCommitted", args: { id: ID, p: 0n } }),
                data: "0x",
            }],
        }),
    };
}

describe("buildProcessTimeline reads the route that made the process", () => {
    beforeEach(() => {
        cachedMock.mockReset();
        cachedMock.mockImplementation(async (_id: number, p: { address: string; eventName: string }) => {
            if (p.address === CORE) return p.eventName === "OrderCommitted" ? [commit] : [];
            if (p.address === COORD) return p.eventName === "Attestation" ? [attested] : [];
            if (p.address === ROUTE) return ROUTE_LOGS[p.eventName] ?? [];
            return [];
        });
    });

    it("carries the route's rows beside the Core's and the coordinator's, in block order", async () => {
        const tl = await buildProcessTimeline(PROCESS);
        expect(tl.events.map((e) => [e.eventName, e.emitter?.contract ?? "", e.blockNumber])).toEqual([
            ["OrderMade", "RouteDeposits", 5n],
            ["HandedIn", "RouteDeposits", 6n],
            ["OrderCommitted", "", 9n],
            ["ProcessCommitted", "RouteDeposits", 9n],
            ["Attestation", "", 12n],
        ]);
        expect(tl.routes).toEqual([{ address: ROUTE, id: ID, p: "0" }]);
        expect(tl.events[0].details.payment).toBe("5");
        expect(tl.missing).toEqual([]);
    });
});
