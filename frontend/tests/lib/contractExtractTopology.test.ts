import { describe, expect, it } from "vitest";
import { extractContract } from "@/lib/data/audit/contractExtract";
import { OrderState, type Order } from "@/lib/core/store";
import { computeCheckoutHash, type Agreement } from "@figaro-protocol/sdk";

// The evidence a forum reads states only what the evidence holds: an order's
// place in its process comes from the chain (a root order's cumulative value
// equals its payment; every later order's is larger), and its parent links only
// from the topology leaf its agreement carries (`Agreement.follows`), and only
// when that agreement's leaves hash to the order's own `checkoutHash`. No order
// is reported as a root for lacking one.
const BUYER = "0x1111111111111111111111111111111111111111";
const SELLER = "0x2222222222222222222222222222222222222222";
const PARENT = `0x${"aa".repeat(32)}`;

/** An order committed over `committed`: its `checkoutHash` is the merkle root of that agreement's leaves. */
function order(payment: bigint, runningTotal: bigint, committed: Agreement): Order {
    return {
        orderHash: `0x${"01".repeat(32)}`, processId: `0x${"02".repeat(32)}`, buyer: BUYER, seller: SELLER,
        payment, runningTotal, state: OrderState.Active, sellerBond: 2n * runningTotal, buyerBond: 2n * payment,
        salt: 1n, commitDeadline: 1n, checkoutHash: computeCheckoutHash(committed),
    } as Order;
}
/** The contract section of an order committed over `held`, read from `held`. */
const extract = (payment: bigint, runningTotal: bigint, held: Agreement) => extractContract(order(payment, runningTotal, held), held);
function agreement(follows?: string[]): Agreement {
    return { buyer: BUYER, seller: SELLER, clauses: [], ...(follows === undefined ? {} : { follows }) } as unknown as Agreement;
}

describe("extractContract — the order's place in its process", () => {
    it("reads a root order from the chain when the agreement carries no topology leaf", () => {
        const c = extract(100n, 100n, agreement());
        expect(c.topology).toEqual({ position: "root", composed: false, follows: [] });
    });

    it("never reports a sub-order as a root when its agreement carries no topology leaf", () => {
        const c = extract(30n, 130n, agreement());
        expect(c.topology).toEqual({ position: "sub-order", composed: false, follows: [] });
    });

    it("reads a root's empty topology leaf as carried, with no parent", () => {
        const c = extract(100n, 100n, agreement([]));
        expect(c.topology).toEqual({ position: "root", composed: true, follows: [] });
    });

    it("carries the parent links of the agreement's topology leaf beside the chain's position", () => {
        const c = extract(30n, 130n, agreement([PARENT]));
        expect(c.topology).toEqual({ position: "sub-order", composed: true, follows: [PARENT] });
    });

    it("reads no parent link from a leaf that holds an empty or blank link: the document is not the order's agreement", () => {
        const c = extractContract(order(30n, 130n, agreement([PARENT])), agreement([PARENT, "", "   "]));
        expect(c.topology).toEqual({ position: "sub-order", composed: false, follows: [] });
    });

    it("reads no parent link from an agreement that does not hash to the order's checkoutHash", () => {
        const other = `0x${"bb".repeat(32)}`;
        const c = extractContract(order(30n, 130n, agreement([PARENT])), agreement([other]));
        expect(c.topology).toEqual({ position: "sub-order", composed: false, follows: [] });
        const uncommitted = { ...order(30n, 130n, agreement([PARENT])), checkoutHash: undefined } as Order;
        expect(extractContract(uncommitted, agreement([PARENT])).topology).toEqual({ position: "sub-order", composed: false, follows: [] });
    });

    it("reads no parent from a clause that happens to carry a follows field", () => {
        const withClause = { ...agreement([]), clauses: [{ clause: `0x${"0c".repeat(32)}`, data: { follows: [PARENT] } }] } as unknown as Agreement;
        expect(extract(30n, 130n, withClause).topology).toEqual({ position: "sub-order", composed: true, follows: [] });
    });
});
