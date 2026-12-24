/**
 * An order's edges have two sources (`deriveOrderTopology`): a designer's
 * draft carries its own, and a committed order's are read from the agreement
 * held for it by the SDK's one read (`signedFollows`), which takes them only
 * from a document that hashes to the order's `checkoutHash`.
 */
import { describe, expect, it } from "vitest";
import { computeCheckoutHash, type Agreement } from "@figaro-protocol/sdk";
import { deriveOrderTopology } from "@/lib/semantic/processTopology";
import type { Order } from "@/lib/core/store";

const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const [ROOT, SUB, OTHER] = [word(1), word(2), word(3)];
const agreement = (follows?: unknown): Agreement =>
    ({ version: "a1", buyer: `0x${"b1".repeat(20)}`, seller: `0x${"a1".repeat(20)}`, clauses: [], ...(follows === undefined ? {} : { follows }) }) as Agreement;
const order = (orderHash: string, rest: Partial<Order>): Order => ({ orderHash, ...rest }) as Order;

describe("deriveOrderTopology", () => {
    it("takes a draft's edges as the canvas holds them, whatever agreement is held", () => {
        const draft = order("draft-b", { follows: ["draft-a"], checkoutHash: word(9) });
        expect(deriveOrderTopology([draft], new Map([[word(9), agreement([ROOT])]]))).toEqual(new Map([["draft-b", ["draft-a"]]]));
    });

    it("reads a committed order's edges from the agreement that hashes to its checkoutHash", () => {
        const root = agreement([]);
        const sub = agreement([ROOT]);
        const orders = [order(ROOT, { checkoutHash: computeCheckoutHash(root) }), order(SUB, { checkoutHash: computeCheckoutHash(sub) })];
        const held = new Map([[computeCheckoutHash(root), root], [computeCheckoutHash(sub), sub]]);
        expect(deriveOrderTopology(orders, held)).toEqual(new Map([[ROOT, []], [SUB, [ROOT]]]));
    });

    it.each([
        ["an agreement held under the order's checkoutHash that does not hash to it", agreement([OTHER])],
        ["a leaf holding a blank link", agreement([ROOT, "", "   "])],
        ["a leaf that is no list", agreement("none")],
        ["an agreement with no topology leaf", agreement()],
    ])("leaves the edges unknown for %s", (_name, held) => {
        const checkoutHash = computeCheckoutHash(agreement([ROOT]));
        expect(deriveOrderTopology([order(SUB, { checkoutHash })], new Map([[checkoutHash, held]])).has(SUB)).toBe(false);
    });

    it("leaves the edges unknown for an order with no agreement held, or with no checkoutHash", () => {
        const sub = agreement([ROOT]);
        const checkoutHash = computeCheckoutHash(sub);
        expect(deriveOrderTopology([order(SUB, { checkoutHash })], new Map()).size).toBe(0);
        expect(deriveOrderTopology([order(SUB, {})], new Map([[checkoutHash, sub]])).size).toBe(0);
    });
});
