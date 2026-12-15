import { describe, it, expect } from "vitest";
import { ActionQueue } from "../src/agent/hitl.js";
import type { ProposedAction, ResolveProcessAction } from "../src/agent/proposer.js";
import type { Hex, Address } from "../src/types.js";

const PID = "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex;
const OH1 = "0x0000000000000000000000000000000000000000000000000000000000000010" as Hex;
const BUYER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const SELLER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;

function mkAction(): ProposedAction {
    const action: ResolveProcessAction = {
        type: "resolve-process",
        description: "Resolve test process",
        processId: PID,
        caller: BUYER,
        commitments: [],
        settlements: [{
            orderHash: OH1,
            seller: SELLER,
            resolution: { sellerPayout: 300n, buyerPayout: 100n, netTransfer: 100n },
        }],
        totalBuyerPayout: 100n,
        totalSellerPayout: 300n,
    };
    return action;
}

describe("ActionQueue", () => {
    it("enqueues and retrieves pending items", () => {
        const queue = new ActionQueue();
        const id = queue.enqueue(mkAction());

        expect(id).toBe(1);
        expect(queue.pending()).toHaveLength(1);
        expect(queue.pending()[0].action.type).toBe("resolve-process");
        expect(queue.pendingCount).toBe(1);
    });

    it("enqueueAll returns multiple IDs", () => {
        const queue = new ActionQueue();
        const ids = queue.enqueueAll([mkAction(), mkAction()]);

        expect(ids).toEqual([1, 2]);
        expect(queue.pending()).toHaveLength(2);
    });

    it("stores approval context on queued items", () => {
        const queue = new ActionQueue<{
            bindingId: string;
            party: string;
        }>();

        queue.enqueue(mkAction(), {
            approvalContext: {
                bindingId: "binding:my-seller:local-anvil",
                party: "seller",
            },
        });

        const item = queue.approve(1);
        expect(item.approvalContext).toEqual({
            bindingId: "binding:my-seller:local-anvil",
            party: "seller",
        });
    });

    it("enqueueAll accepts action entries with approval context", () => {
        const queue = new ActionQueue<{ runtimeSummary: string }>();
        const ids = queue.enqueueAll([
            {
                action: mkAction(),
                approvalContext: {
                    runtimeSummary: "Seller of record · process 0x9c2b…",
                },
            },
            mkAction(),
        ]);

        expect(ids).toEqual([1, 2]);
        expect(queue.get(1)?.approvalContext).toEqual({
            runtimeSummary: "Seller of record · process 0x9c2b…",
        });
        expect(queue.get(2)?.approvalContext).toBeUndefined();
    });

    it("approve transitions to approved state", () => {
        const queue = new ActionQueue();
        queue.enqueue(mkAction());

        const item = queue.approve(1);
        expect(item.status).toBe("approved");
        expect(item.decidedAt).toBeGreaterThan(0);
        expect(queue.pending()).toHaveLength(0);
    });

    it("reject transitions to rejected state with reason", () => {
        const queue = new ActionQueue();
        queue.enqueue(mkAction());

        const item = queue.reject(1, "too risky");
        expect(item.status).toBe("rejected");
        expect(item.rejectionReason).toBe("too risky");
        expect(queue.pending()).toHaveLength(0);
    });

    it("markExecuted sets tx hash", () => {
        const queue = new ActionQueue();
        queue.enqueue(mkAction());
        queue.approve(1);
        queue.markExecuted(1, "0xabc");

        const item = queue.get(1)!;
        expect(item.status).toBe("executed");
        expect(item.txHash).toBe("0xabc");
    });

    it("throws on approve of non-pending item", () => {
        const queue = new ActionQueue();
        queue.enqueue(mkAction());
        queue.approve(1);

        expect(() => queue.approve(1)).toThrow("not pending");
    });

    it("throws on reject of non-pending item", () => {
        const queue = new ActionQueue();
        queue.enqueue(mkAction());
        queue.reject(1);

        expect(() => queue.reject(1)).toThrow("not pending");
    });

    it("throws on markExecuted of non-approved item", () => {
        const queue = new ActionQueue();
        queue.enqueue(mkAction());

        expect(() => queue.markExecuted(1)).toThrow("not approved");
    });

    it("throws on unknown ID", () => {
        const queue = new ActionQueue();
        expect(() => queue.approve(999)).toThrow("not found");
    });

    it("prune removes rejected and executed items", () => {
        const queue = new ActionQueue();
        queue.enqueue(mkAction()); // 1 - will reject
        queue.enqueue(mkAction()); // 2 - will execute
        queue.enqueue(mkAction()); // 3 - stays pending

        queue.reject(1);
        queue.approve(2);
        queue.markExecuted(2);

        const removed = queue.prune();
        expect(removed).toBe(2);
        expect(queue.all()).toHaveLength(1);
        expect(queue.all()[0].id).toBe(3);
    });

    it("get returns undefined for unknown ID", () => {
        const queue = new ActionQueue();
        expect(queue.get(999)).toBeUndefined();
    });
});

describe("ActionQueue — the edges of each check", () => {
    /** Four items: 1 approved, 2 executed, 3 pending, 4 rejected. */
    const oneOfEach = () => {
        const queue = new ActionQueue();
        queue.enqueueAll([mkAction(), mkAction(), mkAction(), mkAction()]);
        queue.approve(1);
        queue.approve(2);
        queue.markExecuted(2);
        queue.reject(4);
        return queue;
    };

    it("enqueueAll keeps a bare action as the item's action", () => {
        const queue = new ActionQueue();
        const action = mkAction();
        queue.enqueueAll([action]);
        expect(queue.get(1)?.action).toBe(action);
    });

    it("finds an item by its own id alone: an id below or above every item names none", () => {
        const queue = new ActionQueue();
        queue.enqueueAll([mkAction(), mkAction()]);
        expect(queue.get(0)).toBeUndefined();
        expect(() => queue.approve(0)).toThrow("Queue item 0 not found");
        expect(() => queue.reject(0)).toThrow("Queue item 0 not found");
        expect(() => queue.markExecuted(0)).toThrow("Queue item 0 not found");
        expect(() => queue.reject(999)).toThrow("Queue item 999 not found");
        expect(() => queue.markExecuted(999)).toThrow("Queue item 999 not found");
        expect(queue.reject(2).id).toBe(2);
        expect(queue.all().map((i) => [i.id, i.status])).toEqual([[1, "pending"], [2, "rejected"]]);
    });

    it("decides a pending item only, whatever the other status is", () => {
        const queue = oneOfEach();
        expect(() => queue.approve(4)).toThrow("Queue item 4 is rejected, not pending");
        expect(() => queue.approve(2)).toThrow("Queue item 2 is executed, not pending");
        expect(() => queue.reject(1)).toThrow("Queue item 1 is approved, not pending");
        expect(() => queue.reject(2)).toThrow("Queue item 2 is executed, not pending");
        expect(() => queue.reject(4)).toThrow("Queue item 4 is rejected, not pending");
    });

    it("a rejection records when it was decided", () => {
        const queue = new ActionQueue();
        queue.enqueue(mkAction());
        const before = Date.now();
        expect(queue.reject(1).decidedAt).toBeGreaterThanOrEqual(before);
    });

    it("counts the pending items alone, and prune keeps the pending and the approved", () => {
        const queue = oneOfEach();
        expect(queue.pendingCount).toBe(1);
        expect(queue.pending().map((i) => i.id)).toEqual([3]);
        expect(queue.prune()).toBe(2);
        expect(queue.all().map((i) => [i.id, i.status])).toEqual([[1, "approved"], [3, "pending"]]);
    });
});
