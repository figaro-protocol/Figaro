/**
 * Only the buyer resolves, and a resolve names every active order of its
 * process.
 *
 * The Core refuses a resolve from anyone but the root buyer, and one that
 * leaves an active order out (K-2, K-3). The app keeps to the same verbs:
 * - `deriveProcessModelFromRuntime` offers the resolve capability to the
 *   buyer of an active order of the process, and to no one else: not the
 *   seller, not a stranger, not a reader with no wallet, and not the buyer
 *   once every order is resolved.
 * - An order of a process read as resolved has no act left, whether or not
 *   its own `OrderResolved` was read: no attestation and no resolve.
 * - `createCapabilityExecutors`'s resolve sends one commitment per active
 *   order of that process, rebuilt from the order, and none of another
 *   process or of a resolved order.
 *
 * Proves: what the app offers and what it sends, for these fixtures. Does not
 * prove: the Core's own refusals, which are K-2 and K-3.
 */
import { describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import { deriveProcessModelFromRuntime } from "@/lib/semantic/deriveProcessModelFromRuntime";
import { activeProcessCommitments, createCapabilityExecutors, type CapabilityExecutorDeps } from "@/lib/semantic/createCapabilityExecutors";
import { coreResolveCall } from "@/lib/core/useFigaroActions";
import { OrderState, type Order } from "@/lib/core/store";
import { madeUpOrder } from "../support/madeUpOrder";
import type { ProcessSummary } from "@/lib/core/walletProcessQueries";
import { computeCommitmentProcessId, computeOrderHash, ZERO_PROCESS_ID } from "@figaro-protocol/sdk";
import { BUYER, SELLER } from "../support/parties";
import { CONFIGURED_CORE as CORE } from "../support/writeSiteMock";

// The root's signed process id is restored under the configured Core.
vi.hoisted(() => {
    process.env.NEXT_PUBLIC_FIGARO_CORE = "0x00000000000000000000000000000000000c0e01";
    // A batch-path order is restored under the verifier's domain.
    process.env.NEXT_PUBLIC_BATCH_VERIFIER = "0x00000000000000000000000000000000000b0e01";
});

const VERIFIER: Hex = "0x00000000000000000000000000000000000b0e01";
const STRANGER = "0x3333333333333333333333333333333333333333";
const PROCESS = `0x${"ab".repeat(32)}`;
const OTHER_PROCESS = `0x${"ac".repeat(32)}`;

function order(n: number, over: Partial<Order> = {}): Order {
    return madeUpOrder({
        orderHash: `0x${n.toString(16).padStart(2, "0").repeat(32)}`,
        processId: PROCESS,
        buyer: BUYER,
        seller: SELLER,
        token: `0x${"44".repeat(20)}`,
        runningTotal: BigInt(n),
        salt: BigInt(n),
        commitDeadline: 0n,
        checkoutHash: `0x${"ef".repeat(32)}`,
        ...over,
    });
}

const summary: ProcessSummary = { processId: PROCESS, orderCount: 2, hasActive: true, createdAt: 0, orders: [] };

/** One committed clause, so each party has its re-assertion to offer. */
const oneClause = new Map([[`0x${"ef".repeat(32)}`, {
    version: "a1", buyer: BUYER, seller: SELLER,
    clauses: [{ clause: `0x${"01".repeat(32)}`, data: { note: "committed" } }],
}]]) as unknown as Parameters<typeof deriveProcessModelFromRuntime>[2];

const resolveOffered = (orders: Order[], address?: string) =>
    deriveProcessModelFromRuntime(summary, orders, new Map(), address).capabilities
        .some((c) => c.actionKind === "resolve-process");

/** Orders as read where the process's `ProcessResolved` was read and their own events were not. */
const closed = (orders: Order[]) => orders.map((o) => ({ ...o, processResolved: true }));

describe("the resolve capability is the buyer's alone", () => {
    const open = [order(1), order(2)];

    it("is offered to the buyer of an active order", () => {
        expect(resolveOffered(open, BUYER)).toBe(true);
    });

    it("is offered to no seller, no stranger and no reader without a wallet", () => {
        expect(resolveOffered(open, SELLER)).toBe(false);
        expect(resolveOffered(open, STRANGER)).toBe(false);
        expect(resolveOffered(open, undefined)).toBe(false);
    });

    it("an order's attestation acts are its two parties' own: none reaches a stranger", () => {
        const orderActs = (address: string) => deriveProcessModelFromRuntime(summary, open, oneClause, address)
            .orders.flatMap((o) => o.capabilities.map((c) => c.actionKind));
        expect(orderActs(SELLER).length).toBeGreaterThan(0);
        expect(orderActs(BUYER).length).toBeGreaterThan(0);
        expect(orderActs(STRANGER)).toEqual([]);
    });

    it("once the process is read as resolved, no party is offered an attestation or the resolve, and each order is named Resolved", () => {
        for (const address of [BUYER, SELLER]) {
            const model = deriveProcessModelFromRuntime(summary, closed(open), oneClause, address);
            expect(model.orders.map((o) => [o.state, o.capabilities])).toEqual([["Resolved", []], ["Resolved", []]]);
            expect(model.capabilities).toEqual([]);
        }
    });

    it("is offered to no one once every order is resolved", () => {
        expect(resolveOffered(open.map((o) => ({ ...o, state: OrderState.Resolved })), BUYER)).toBe(false);
    });
});

describe("a resolve names every active order of its process, and only those", () => {
    // The root as both parties signed it: processId 0. Its process id is the
    // digest of that commitment under the Core's domain, as the Core derives
    // it, and every order of the process carries that id in the store.
    const TOKEN = `0x${"44".repeat(20)}` as Hex;
    const signedRoot = {
        processId: ZERO_PROCESS_ID as Hex,
        buyer: BUYER as Hex,
        seller: SELLER as Hex,
        token: TOKEN,
        payment: 700n,
        runningTotal: 700n,
        checkoutHash: `0x${"e1".repeat(32)}` as Hex,
        salt: 11n,
        commitDeadline: 9_000n,
    };
    const ROOT_PROCESS = computeCommitmentProcessId(signedRoot, 31337, CORE);
    // A sub-order: its running total (700 + 300) differs from its payment,
    // and every field differs from the root's.
    const signedSub = {
        processId: ROOT_PROCESS,
        buyer: BUYER as Hex,
        seller: STRANGER as Hex,
        token: TOKEN,
        payment: 300n,
        runningTotal: 1_000n,
        checkoutHash: `0x${"e2".repeat(32)}` as Hex,
        salt: 22n,
        commitDeadline: 9_500n,
    };
    // Each order as the chain emits it: its hash is made from its own fields,
    // under the contract that holds it.
    const stored = (c: typeof signedRoot, over: Partial<Order> = {}, contract: Hex = CORE): Order => ({
        ...c,
        processId: ROOT_PROCESS,
        orderHash: computeOrderHash(c, 31337, contract),
        state: OrderState.Active,
        sellerBond: 2n * c.runningTotal,
        buyerBond: 2n * c.payment,
        ...over,
    });

    it("sends each active order's signed commitment, field by field, and no other", async () => {
        const resolveProcess = vi.fn(async () => `0x${"11".repeat(32)}` as Hex);
        const orders = [
            stored(signedRoot),
            stored(signedSub),
            stored({ ...signedSub, salt: 33n }, { state: OrderState.Resolved }),
            stored({ ...signedSub, salt: 44n }, { processId: OTHER_PROCESS }),
        ];
        const deps = {
            publicClient: { chain: { id: 31337 } },
            processOrders: orders,
            processAgreements: new Map(),
            resolveProcess,
            submitAttestation: vi.fn(),
            registerMember: vi.fn(),
            updateMemberProfile: vi.fn(),
            withdrawMemberDeposit: vi.fn(),
            confirmResolve: () => true,
            confirmWithdraw: () => true,
        } as unknown as CapabilityExecutorDeps;
        await createCapabilityExecutors(deps).executorCallbacks.resolveProcess(ROOT_PROCESS);
        expect(resolveProcess).toHaveBeenCalledTimes(1);
        const [processId, commitments] = resolveProcess.mock.calls[0] as unknown as [string, unknown[]];
        expect(processId).toBe(ROOT_PROCESS);
        // The root goes back with processId 0 and the sub-order with the
        // root's id: the Core recomputes each order's hash from these fields.
        expect(commitments).toEqual([signedRoot, signedSub]);

        // The gas cost the order page reads before the resolve is read for
        // this same call: the commitments the resolve sends, to the Core.
        const priced = activeProcessCommitments(orders, ROOT_PROCESS, 31337);
        expect(priced.onBatchPath).toBe(false);
        expect(priced.commitments).toEqual(commitments);
        expect(coreResolveCall(ROOT_PROCESS, priced.commitments)).toMatchObject({
            address: CORE, functionName: "resolveProcess", args: [ROOT_PROCESS, [signedRoot, signedSub]],
        });
    });

    it("names no commitment with no connected chain, nor for a process with no open order", () => {
        const orders = [stored(signedRoot)];
        expect(() => activeProcessCommitments(orders, ROOT_PROCESS, undefined)).toThrow(/No connected chain/);
        expect(() => activeProcessCommitments(orders, OTHER_PROCESS, 31337)).toThrow(/No active orders/);
        expect(() => activeProcessCommitments(closed(orders), ROOT_PROCESS, 31337)).toThrow(/No active orders/);
    });

    it("builds nothing when one open order's row does not hash to its own order hash: the process resolves whole", () => {
        const altered = stored(signedSub, { payment: signedSub.payment + 1n });
        expect(() => activeProcessCommitments([stored(signedRoot), altered], ROOT_PROCESS, 31337)).toThrow(/does not hash to its own order hash/);
    });

    it("marks a process on the batch path, whose resolve goes to a relay and has no gas cost line", () => {
        const processId = computeCommitmentProcessId(signedRoot, 31337, VERIFIER);
        const batched = activeProcessCommitments([stored(signedRoot, { path: "batch", processId }, VERIFIER)], processId, 31337);
        expect(batched.onBatchPath).toBe(true);
        expect(activeProcessCommitments([stored(signedRoot)], ROOT_PROCESS, 31337).onBatchPath).toBe(false);
    });
});
