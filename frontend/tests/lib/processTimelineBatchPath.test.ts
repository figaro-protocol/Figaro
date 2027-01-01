/**
 * The evidence timeline reads BOTH paths for the page's own deployment: the
 * order events at FigaroCore and at FigaroBatchVerifier, the attestations at
 * the coordinator and at the verifier, each row tagged with the `universe` that
 * emitted it, the token's decimals from whichever commit exists. For another
 * deployment (a link names a core) the site's verifier means nothing and is
 * never scanned.
 *
 * Proves: OrderCommitted, OrderResolved and Attestation emitted by the verifier
 * alone reach `buildProcessTimeline`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EV_ORDER_COMMITTED } from "@figaro-protocol/sdk";
import { attestationLog, orderCommittedLog, orderResolvedLog, processResolvedLog, withArgs, word, type FixtureLog } from "./__fixtures__/coreLogs";
import { activeChain } from "@/lib/shared/chains";

const { cachedMock, CORE, VERIFIER, COORD } = vi.hoisted(() => ({
    cachedMock: vi.fn(),
    CORE: "0x3333333333333333333333333333333333333333",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    COORD: "0x1111111111111111111111111111111111111111",
}));

vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    ...(await import("../support/historyViewMock")).historyViewMock(() => client()),
    cachedGetContractEvents: (...a: unknown[]) => cachedMock(...a),
    deploymentBlock: () => 0n,
    // The page's scan client: the timeline's point reads (the chain id, a
    // block's time, the token's decimals) go through it beside the scans.
    scanClient: () => client(),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER }, coordinator: () => COORD, batchVerifier: () => VERIFIER }));
vi.mock("@/lib/shared/clauseSpecSource", () => ({
    describeAttestation: () => ({ clauseTitle: "Clause", eventLabel: "Stage" }),
}));

import { buildProcessTimeline } from "@/lib/data/audit/processTimeline";
import { BUYER, SELLER } from "../support/parties";

const PROCESS = word(0xab);
const ORDER = word(0x0d);
const CLAUSE = word(0xc1a);

// Each log carries the args the cache attaches: decoded back from the encoded
// topics and data, so the args cannot differ from the bytes.
const commit: FixtureLog = withArgs(orderCommittedLog({ address: VERIFIER, blockNumber: 4n, orderHash: ORDER, processId: PROCESS, buyer: BUYER, seller: SELLER, payment: 5_000_000n }), EV_ORDER_COMMITTED);
const resolved = orderResolvedLog({ address: VERIFIER, blockNumber: 9n, orderHash: ORDER, processId: PROCESS, sellerPayout: 5_000_000n, buyerPayout: 0n });
const closed = processResolvedLog({ address: VERIFIER, blockNumber: 9n, processId: PROCESS, buyer: BUYER });
const attested = attestationLog({ address: VERIFIER, blockNumber: 6n, orderHash: ORDER, processId: PROCESS, attester: SELLER, clauseId: CLAUSE, stage: 1, contentRef: word(0xba) });

function client() {
    return {
        getChainId: async () => activeChain.id,
        getBlock: async () => ({ timestamp: 1n }),
        readContract: vi.fn(async () => 6),
    };
}

describe("buildProcessTimeline folds both paths", () => {
    beforeEach(() => {
        cachedMock.mockReset();
        cachedMock.mockImplementation(async (_id: number, p: { address: string; eventName: string }) => {
            if (p.address !== VERIFIER) return [];
            return [commit, resolved, attested].filter((l) => l.topics[0] && (
                (p.eventName === "OrderCommitted" && l === commit) ||
                (p.eventName === "OrderResolved" && l === resolved) ||
                (p.eventName === "Attestation" && l === attested)
            ));
        });
    });

    it("shows a batched commit, resolution and attestation, each tagged batch, with the amounts in the token's decimals", async () => {
        const tl = await buildProcessTimeline(PROCESS);
        expect(tl.events.map((e) => [e.eventName, e.universe])).toEqual([
            ["OrderCommitted", "batch"],
            ["Attestation", "batch"],
            ["OrderResolved", "batch"],
        ]);
        expect(tl.summary.orderCount).toBe(1);
        expect(tl.summary.resolvedCount).toBe(1);
        expect(tl.summary.totalPayment).toBe("5");
        expect(tl.batchVerifierAddress).toBe(VERIFIER);
    });

    it("counts an order of a resolved process as resolved and paid when its own event was not read, and names the event unread", async () => {
        cachedMock.mockImplementation(async (_id: number, p: { address: string; eventName: string }) =>
            p.address !== VERIFIER ? [] : p.eventName === "OrderCommitted" ? [commit] : p.eventName === "ProcessResolved" ? [closed] : []);
        const tl = await buildProcessTimeline(PROCESS);
        // The order's payment is 5 and its running total 5: its seller locked
        // 10 and gets 15, its buyer locked 10 and gets 5.
        expect(tl.summary).toEqual({ orderCount: 1, resolvedCount: 1, totalPayment: "5", totalSellerPayout: "15", totalBuyerPayout: "5" });
        expect(tl.events.map((e) => e.eventName)).toEqual(["OrderCommitted"]);
        expect(tl.missing).toContainEqual({
            part: "the payout of an order of a resolved process", orderHash: ORDER, reason: "its OrderResolved event is not in the logs read",
        });
    });

    it("names the process's own event unread where only its order's was read, and nothing once both are", async () => {
        const unread = { part: `the resolution of process ${PROCESS}`, reason: "its ProcessResolved event is not in the logs read" };
        expect((await buildProcessTimeline(PROCESS)).missing).toContainEqual(unread);
        const both: Record<string, unknown[]> = { OrderCommitted: [commit], OrderResolved: [resolved], ProcessResolved: [closed] };
        cachedMock.mockImplementation(async (_id: number, p: { address: string; eventName: string }) => p.address === VERIFIER ? both[p.eventName] ?? [] : []);
        const whole = await buildProcessTimeline(PROCESS);
        expect(whole.missing.filter((m) => m.reason.includes("not in the logs read"))).toEqual([]);
        expect(whole.summary.resolvedCount).toBe(1);
    });

    it("counts an order of an open process as neither resolved nor unread", async () => {
        cachedMock.mockImplementation(async (_id: number, p: { address: string; eventName: string }) =>
            p.address === VERIFIER && p.eventName === "OrderCommitted" ? [commit] : []);
        const tl = await buildProcessTimeline(PROCESS);
        expect(tl.summary).toMatchObject({ resolvedCount: 0, totalSellerPayout: "0", totalBuyerPayout: "0" });
        expect(tl.missing.filter((m) => m.part.includes("resolved process"))).toEqual([]);
    });

    it("never scans the site's verifier for a core other than the page's deployment's", async () => {
        await buildProcessTimeline(PROCESS, "0x992f81049444A5275b4F92e69805a2F8c88B6386");
        const asked = cachedMock.mock.calls.map((c) => (c[1] as { address: string }).address.toLowerCase());
        expect(asked).not.toContain(VERIFIER.toLowerCase());
    });
});
