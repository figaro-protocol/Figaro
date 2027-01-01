/**
 * The evidence file a party hands a forum is whole, and says what it lacks.
 *
 * The record for ONE process is built from a fixed set of chain events (the
 * encoded logs of `__fixtures__/coreLogs.ts`, served where a node would serve
 * them) and compared with those events: every committed order, every
 * resolution and every attestation of the process appears once, tagged with the
 * path that emitted it, with its transaction and its amounts in the process's
 * token. When one input is missing, the record names the missing part and the
 * reason in `missing`, and invents nothing.
 *
 * Proves: the record's timeline and per-order bundles hold the events of both
 * paths once each; each party's members-registry entry says live or withdrawn as
 * the roster has it; each of five missing inputs (an agreement, a clause spec, the
 * attestation read, the timeline, the token's decimals) reaches `missing`; the
 * process's token comes from the commitment, never from a clause.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { attestationLog, eventBytes, orderCommittedLog, orderResolvedLog, processResolvedLog, word, type FixtureLog } from "./__fixtures__/coreLogs";
import { keyOf, primeClauseSpecs } from "./primeClauseSpecs";
import { activeChain } from "@/lib/shared/chains";
import { OrderState, type Order } from "@/lib/core/store";
import { encodeFunctionData, type Abi } from "viem";
import { MEMBERS_REGISTRY_ABI, MULTICALL3_ABI, MULTICALL3_ADDRESS, type Agreement } from "@figaro-protocol/sdk";

const { logsMock, CORE, VERIFIER, COORD, MEMBERS } = vi.hoisted(() => ({
    logsMock: vi.fn(),
    CORE: "0x3333333333333333333333333333333333333333",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    COORD: "0x1111111111111111111111111111111111111111",
    MEMBERS: "0x4444444444444444444444444444444444444444",
}));

vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    ...(await import("../support/historyViewMock")).historyViewMock(() => client()),
    scanClient: () => client(),
    cachedGetContractEvents: (...a: unknown[]) => logsMock("timeline", ...a),
    cachedGetLogs: (...a: unknown[]) => logsMock("indexer", ...a),
    deploymentBlock: () => 0n,
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER }, coordinator: () => COORD, batchVerifier: () => VERIFIER }));
vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    REGISTRY_CONTRACTS: { membersRegistry: MEMBERS },
}));
// The parties' profiles, as the invoice's tax numbers read them: each is the
// profile in force at the order's commit. One states a tax number.
vi.mock("@/lib/registries/profileFetcher", () => ({
    fetchMemberProfile: async (uri: string) => ({ name: "A member", ...(uri === "ipfs://seller-taxed" ? { taxNumber: "TAX-1" } : {}) }),
}));
// Each order's invoice stands in as the seller's tax number it would name.
vi.mock("@/lib/data/audit/documentProjection", () => ({
    projectDocuments: (_layouts: unknown, orders: Order[], _agreements: unknown, taxNumberOf?: TaxNumberOf) =>
        orders.map((o) => ({ genre: "invoice", title: taxNumberOf?.(o, "seller") ?? "no tax number", header: [] })),
    statementsDocument: () => ({ genre: "", title: "", header: [] }),
}));

import { buildAuditBundleData } from "@/lib/data/audit/auditBundlePdf";
import type { TaxNumberOf } from "@/lib/data/audit/documentProjection";
import { BUYER, SELLER, TOKEN, DESIGNER } from "../support/parties";

const PROCESS = word(0xab);
const OTHER_TOKEN = "0x00000000000000000000000000000000000000d2";
const ORDER_A = word(0x0a);
const ORDER_B = word(0x0b);
const ORDER_C = word(0x0c);
const CHECKOUT = { [ORDER_A]: word(0xca), [ORDER_B]: word(0xcb), [ORDER_C]: word(0xcc) } as Record<string, string>;
const UNLOADED_CLAUSE = word(0xdead);
const PAYMENT = { [ORDER_A]: 5_000_000n, [ORDER_B]: 3_000_000n, [ORDER_C]: 2_000_000n } as Record<string, bigint>;

let processLogClause: `0x${string}`;
let commerceClause: `0x${string}`;
beforeAll(async () => {
    await primeClauseSpecs(["figaro-courier-process", "figaro-commerce"]);
    processLogClause = keyOf("figaro-courier-process");
    commerceClause = keyOf("figaro-commerce");
});

function commit(address: string, block: bigint, orderHash: `0x${string}`): FixtureLog {
    return {
        ...orderCommittedLog({ address, blockNumber: block, orderHash, processId: PROCESS, buyer: BUYER, seller: SELLER, payment: PAYMENT[orderHash] }),
        args: { orderHash, processId: PROCESS, buyer: BUYER, seller: SELLER, token: TOKEN, payment: PAYMENT[orderHash] },
    };
}
const resolve = (address: string, block: bigint, orderHash: `0x${string}`) =>
    orderResolvedLog({ address, blockNumber: block, orderHash, processId: PROCESS, sellerPayout: PAYMENT[orderHash], buyerPayout: 0n });
const attest = (address: string, block: bigint, orderHash: `0x${string}`, clauseId: `0x${string}`, contentRef: `0x${string}`) =>
    attestationLog({ address, blockNumber: block, orderHash, processId: PROCESS, attester: SELLER, clauseId, stage: 1, contentRef });

// Two orders committed and resolved on the direct path, one on the batch path.
const COMMITS = [commit(CORE, 1n, ORDER_A), commit(CORE, 2n, ORDER_B), commit(VERIFIER, 3n, ORDER_C)];
/** The resolution's own event, for the whole process. */
const CLOSED = processResolvedLog({ address: CORE, blockNumber: 9n, processId: PROCESS, buyer: BUYER, orderCount: 3n });
const RESOLVES = [resolve(CORE, 7n, ORDER_A), resolve(CORE, 7n, ORDER_B), resolve(VERIFIER, 8n, ORDER_C)];
const REF_A = word(0xa1);
const REF_C = word(0xc1);

/** One event of the members registry at `blockNumber`, in a transaction whose
 *  hash repeats `tx`. */
function memberLog(eventName: string, member: string, metadataURI: string, blockNumber: bigint, logIndex: number, tx: string): FixtureLog {
    const bytes = eventBytes(MEMBERS_REGISTRY_ABI as Abi, eventName, { member, metadataURI, amount: 0n, releaseAt: 0n });
    return { address: MEMBERS, ...bytes, blockNumber, logIndex, transactionHash: `0x${tx.repeat(32)}`, blockHash: word(Number(blockNumber)) };
}
/** Both parties registered; the buyer asked to withdraw since. */
const REGISTERED = [memberLog("MemberRegistered", SELLER, "ipfs://seller", 1n, 0, "5a"), memberLog("MemberRegistered", BUYER, "ipfs://buyer", 1n, 1, "5b")];
const WITHDRAWN = [memberLog("MemberWithdrawalRequested", BUYER, "", 4n, 0, "5c")];

let attestations: FixtureLog[];
let profileUpdates: FixtureLog[];
let failures: { timeline?: string; attestationIndexer?: boolean; decimals?: boolean };

function serve(kind: string, _chainId: number, p: { address: string; eventName: string }) {
    if (kind === "timeline" && failures.timeline === p.eventName) throw new Error("rpc down");
    if (kind === "indexer" && failures.attestationIndexer && p.eventName === "Attestation") throw new Error("rpc down");
    const table: Record<string, FixtureLog[]> = { OrderCommitted: COMMITS, OrderResolved: RESOLVES, ProcessResolved: [CLOSED], Attestation: attestations, MemberRegistered: REGISTERED, MemberProfileUpdated: profileUpdates, MemberWithdrawalRequested: WITHDRAWN };
    return (table[p.eventName] ?? []).filter((l) => l.address.toLowerCase() === p.address.toLowerCase());
}

/** Commit transaction → the Multicall3 bundle it was, where a test sets one. */
let feeBundles: Record<string, { from: string; to: string; input: string }> = {};

function client() {
    return {
        getChainId: async () => activeChain.id,
        getBlock: async () => ({ timestamp: 1_700_000_000n }),
        readContract: async () => { if (failures.decimals) throw new Error("no decimals"); return 6; },
        // Each direct commit was sent to the Core itself, with no order fee,
        // unless a test names the transaction of one that paid.
        getTransaction: async ({ hash }: { hash: string }) => feeBundles[hash] ?? { from: BUYER, to: CORE, input: "0x" },
        // A batched order's fee is read with the receipt of the transaction
        // that landed its batch: it holds that transaction's commit events.
        getTransactionReceipt: async ({ hash }: { hash: string }) => ({ logs: COMMITS.filter((l) => l.transactionHash === hash) }),
    };
}

function orderOf(orderHash: `0x${string}`): Order {
    return {
        orderHash, processId: PROCESS, buyer: BUYER, seller: SELLER, token: TOKEN, checkoutHash: CHECKOUT[orderHash],
        payment: PAYMENT[orderHash], runningTotal: PAYMENT[orderHash], state: OrderState.Resolved,
        sellerBond: 0n, buyerBond: 0n, salt: 1n, commitDeadline: 1n,
        // Committed after both parties registered (block 1).
        blockNumber: 2,
    } as Order;
}
const ORDERS = [orderOf(ORDER_A), orderOf(ORDER_B), orderOf(ORDER_C)];
function agreementsFor(clauses: Agreement["clauses"] = [], skip: string[] = []) {
    return new Map(
        [ORDER_A, ORDER_B, ORDER_C]
            .filter((o) => !skip.includes(o))
            .map((o) => [CHECKOUT[o], { buyer: BUYER, seller: SELLER, clauses } as unknown as Agreement] as const),
    );
}
const build = (agreements = agreementsFor()) =>
    buildAuditBundleData(PROCESS, ORDERS, activeChain.id, agreements, {});

beforeEach(() => {
    failures = {};
    feeBundles = {};
    profileUpdates = [];
    attestations = [attest(COORD, 5n, ORDER_A, processLogClause, REF_A), attest(VERIFIER, 6n, ORDER_C, processLogClause, REF_C)];
    logsMock.mockReset();
    logsMock.mockImplementation(serve);
});

describe("the evidence file holds the process's events, once each", () => {
    it("lists every commit, resolution and attestation with its path, transaction and amount in the token", async () => {
        const data = await build();
        const events = data.timeline!.events;
        const row = (name: string, orderHash: string) => events.filter((e) => e.eventName === name && e.orderHash === orderHash);

        for (const log of COMMITS) {
            const orderHash = log.args!.orderHash as string;
            const rows = row("OrderCommitted", orderHash);
            expect(rows).toHaveLength(1);
            expect(rows[0].universe).toBe(log.address === VERIFIER ? "batch" : "direct");
            expect(rows[0].txHash).toBe(log.transactionHash);
            expect(rows[0].details.token).toBe(TOKEN);
            expect(rows[0].details.payment).toBe(String(Number(PAYMENT[orderHash]) / 1e6));
        }
        for (const log of RESOLVES) {
            const orderHash = log.args!.orderHash as string;
            const rows = row("OrderResolved", orderHash);
            expect(rows).toHaveLength(1);
            expect(rows[0].universe).toBe(log.address === VERIFIER ? "batch" : "direct");
            expect(rows[0].txHash).toBe(log.transactionHash);
            expect(rows[0].details.sellerPayout).toBe(String(Number(PAYMENT[orderHash]) / 1e6));
        }
        for (const log of attestations) {
            const rows = row("Attestation", log.args!.orderHash as string);
            expect(rows).toHaveLength(1);
            expect(rows[0].universe).toBe(log.address === VERIFIER ? "batch" : "direct");
            expect(rows[0].txHash).toBe(log.transactionHash);
            expect(rows[0].details.contentRef).toBe(log.args!.contentRef);
        }
        expect(events).toHaveLength(COMMITS.length + RESOLVES.length + attestations.length);
        expect(data.timeline!.summary).toMatchObject({ orderCount: 3, resolvedCount: 3, totalPayment: "10" });
    });

    it("holds one bundle per order, each with its own attestations tagged by path, and names once the batched order's fee it could not read", async () => {
        const data = await build();
        expect(data.perOrderBundles.map((b) => b.contract.orderHash)).toEqual([ORDER_A, ORDER_B, ORDER_C]);
        const entries = (orderHash: string) => data.perOrderBundles.find((b) => b.contract.orderHash === orderHash)!
            .processLogs.logs.flatMap((g) => g.events.map((e) => [e.universe, e.contentRef, e.transactionHash]));
        expect(entries(ORDER_A)).toEqual([["direct", REF_A, attestations[0].transactionHash]]);
        expect(entries(ORDER_B)).toEqual([]);
        expect(entries(ORDER_C)).toEqual([["batch", REF_C, attestations[1].transactionHash]]);
        expect(data.tokenDecimals).toBe(6);
        // The batched order's fee is paid in the transaction that landed its
        // batch. The stand-in's is no relay operator's landing, so the file
        // does not read a fee from it, and says so once.
        expect(data.missing).toEqual([{
            part: `Order fee of order ${ORDER_C}`,
            orderHash: ORDER_C,
            reason: `the transaction that landed its batch is not laid out as this project's relay lays one out (the operator's call to its own account, a redemption for each order the operator is no party of, three transfers for each order, then settleBatch), so this report reads no fee from it; the transaction is ${ORDER_C}`,
        }]);
    });

    it("says the live seller is registered and the buyer who withdrew is not", async () => {
        const data = await build();
        for (const bundle of data.perOrderBundles) {
            expect(bundle.membersRegistry.seller).toMatchObject({ registered: true, metadataURI: "ipfs://seller", auditSignificant: false });
            expect(bundle.membersRegistry.buyer).toMatchObject({ registered: false, metadataURI: "ipfs://buyer", auditSignificant: true });
            expect(bundle.membersRegistry.buyer.notice).toMatch(/WITHDRAWN/);
        }
    });

    it("takes the profile the seller updated after it registered: its tax number on the invoice, its address in the registry entry, beside the registration's own block", async () => {
        // Updated in the block after it registered, which is the block of the commits.
        profileUpdates = [memberLog("MemberProfileUpdated", SELLER, "ipfs://seller-taxed", 2n, 0, "5d")];
        const data = await build();
        expect(data.documents.filter((d) => d.genre === "invoice").map((d) => d.title)).toEqual(["TAX-1", "TAX-1", "TAX-1"]);
        expect(data.perOrderBundles[0].membersRegistry.seller).toMatchObject({
            registered: true, metadataURI: "ipfs://seller-taxed", registeredAtBlock: 1, registrationTransactionHash: REGISTERED[0].transactionHash,
        });
    });
});

describe("the evidence file names what it does not contain", () => {
    it("shows, on the commit's line of the timeline, the order fee its sender paid, read from the commit's transaction", async () => {
        const input = encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3Value", args: [[
            { target: DESIGNER, allowFailure: false, value: 10n ** 15n, callData: "0x" },
            { target: CORE as `0x${string}`, allowFailure: false, value: 0n, callData: "0x12345678" },
        ]] });
        // The stand-in's commit of an order is in the transaction of the same hash.
        feeBundles = { [ORDER_A]: { from: SELLER, to: MULTICALL3_ADDRESS, input } };
        const data = await build();
        const committed = (o: string) => data.timeline!.events.find((e) => e.orderHash === o && e.eventName === "OrderCommitted")!.details;
        expect(committed(ORDER_A).orderFee).toBe("0.001 ETH");
        expect(committed(ORDER_A).orderFeePaidBy).toBe(SELLER);
        expect(committed(ORDER_A).orderFeePaidTo.toLowerCase()).toBe(`${DESIGNER} 0.001 eth`);
        expect(committed(ORDER_B).orderFee).toBeUndefined();
        expect(committed(ORDER_C).orderFee).toBeUndefined();
    });

    const parts = (data: { missing: readonly { part: string; reason: string }[] }) => data.missing.map((m) => `${m.part} | ${m.reason}`);

    it("names an order whose agreement was not loaded, and still lists its events", async () => {
        const data = await build(agreementsFor([], [ORDER_B]));
        expect(data.perOrderBundles.map((b) => b.contract.orderHash)).toEqual([ORDER_A, ORDER_C]);
        const missing = data.missing.filter((m) => m.orderHash === ORDER_B);
        expect(missing).toHaveLength(1);
        expect(missing[0].part).toMatch(/agreement/i);
        expect(missing[0].reason).toContain("not loaded");
        expect(data.timeline!.events.some((e) => e.orderHash === ORDER_B && e.eventName === "OrderCommitted")).toBe(true);
    });

    it("reads the attestations of an order whose agreement was not loaded, and names what of them it cannot place", async () => {
        attestations = [attest(COORD, 5n, ORDER_B, UNLOADED_CLAUSE, REF_A)];
        const data = await build(agreementsFor([], [ORDER_B]));
        const named = data.missing.filter((m) => m.orderHash === ORDER_B).map((m) => m.part);
        expect(named).toHaveLength(2);
        expect(named[1]).toContain(REF_A);

        failures.attestationIndexer = true;
        const unread = await build(agreementsFor([], [ORDER_B]));
        expect(unread.missing.filter((m) => m.orderHash === ORDER_B).map((m) => m.part)).toContain(`Attestations of order ${ORDER_B}`);
    });

    it("names an attestation whose clause spec was not loaded, with its fingerprint, and a clause whose spec was not loaded", async () => {
        attestations = [attest(COORD, 5n, ORDER_A, UNLOADED_CLAUSE, REF_A)];
        const agreements = agreementsFor([{ clause: UNLOADED_CLAUSE, data: { x: "1" } } as never]);
        const data = await build(agreements);
        const text = parts(data).join("\n");
        expect(text).toContain(REF_A);
        expect(text).toContain(`Spec of clause ${UNLOADED_CLAUSE}`);
        expect(text).toContain("spec");
        // Nothing is invented: the attestation is in no clause's timeline.
        expect(data.perOrderBundles[0].processLogs.logs).toEqual([]);
    });

    it("names the attestations of an order whose attestation read failed, instead of an empty list", async () => {
        failures.attestationIndexer = true;
        const data = await build();
        const missing = data.missing.filter((m) => m.part.includes("ttestation"));
        expect(missing.map((m) => m.orderHash).sort()).toEqual([ORDER_A, ORDER_B, ORDER_C].sort());
        expect(missing[0].reason).toContain("failed");
        expect(data.perOrderBundles).toHaveLength(3);
    });

    it("names the timeline when its read failed", async () => {
        failures.timeline = "OrderCommitted";
        const data = await build();
        expect(data.timeline).toBeNull();
        expect(data.missing.map((m) => m.part)).toContain("Process timeline");
        expect(data.missing.find((m) => m.part === "Process timeline")!.reason).toContain("failed");
    });

    it("names the amounts' unit when the token's decimals could not be read", async () => {
        failures.decimals = true;
        const data = await build();
        expect(data.tokenDecimals).toBeUndefined();
        expect(parts(data).join("\n")).toContain("decimals");
        expect(data.timeline!.missing.length).toBeGreaterThan(0);
    });
});

describe("the process's token is the commitment's", () => {
    it("shows the token the chain's event names when a clause names another", async () => {
        const agreements = agreementsFor([{ clause: commerceClause, data: { token: OTHER_TOKEN, lineItems: [] } } as never]);
        const data = await build(agreements);
        for (const b of data.perOrderBundles) expect(b.contract.token).toBe(TOKEN);
    });
});
