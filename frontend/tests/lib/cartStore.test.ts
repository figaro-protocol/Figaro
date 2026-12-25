/**
 * The buyer's cart (`lib/checkout/cartStore.ts`): what it holds after each
 * act, and where the browser keeps it.
 *
 * A line is one catalog item of one seller. Adding the same item of the same
 * seller raises its quantity; the same item id under another seller is another
 * line. The cart is kept under a name that carries the chain and the Core's
 * address, so a line picked on one deployment never reaches another's checkout.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { useCartStore } from "@/lib/checkout/cartStore";
import { activeChain } from "@/lib/shared/chains";
import { CONTRACTS } from "@/lib/core/contracts";

const tea = { catalogItemId: "tea", sellerId: "s1", sellerAddress: "0xS1", sellerName: "First", name: "Tea", price: "5", quantity: 1 };
const cup = { catalogItemId: "cup", sellerId: "s1", sellerAddress: "0xS1", sellerName: "First", name: "Cup", price: "9", quantity: 2 };
const otherSellersTea = { ...tea, sellerId: "s2", sellerAddress: "0xS2", sellerName: "Second" };

const cart = () => useCartStore.getState();
/** Each line as `item@seller x quantity`, in the cart's order. */
const lines = () => cart().items.map((i) => `${i.catalogItemId}@${i.sellerId} x${i.quantity}`);

beforeEach(() => {
    cart().clearCart();
});

describe("the cart", () => {
    it("starts empty", () => {
        expect(cart().items).toEqual([]);
    });

    it("holds an added line whole, clause values included", () => {
        const withClauses = { ...tea, imageURI: "ipfs://img", clauseValues: { freight: { class: 55 } } };
        cart().addItem(withClauses);
        expect(cart().items).toEqual([withClauses]);
    });

    it("adds the quantity to the line of the same item and seller, and keeps its place", () => {
        cart().addItem(tea);
        cart().addItem(cup);
        cart().addItem({ ...tea, quantity: 3 });
        expect(lines()).toEqual(["tea@s1 x4", "cup@s1 x2"]);
    });

    it("keeps the same item id of another seller as its own line", () => {
        cart().addItem(tea);
        cart().addItem(otherSellersTea);
        expect(lines()).toEqual(["tea@s1 x1", "tea@s2 x1"]);
        expect(cart().items[1].sellerAddress).toBe("0xS2");
    });

    it("removeItem takes one from the line's quantity, and only from that seller's line", () => {
        cart().addItem({ ...tea, quantity: 3 });
        cart().addItem({ ...otherSellersTea, quantity: 3 });
        cart().removeItem("tea", "s2");
        expect(lines()).toEqual(["tea@s1 x3", "tea@s2 x2"]);
    });

    it("removeItem drops the line when its last one goes, and leaves the others", () => {
        cart().addItem(tea);
        cart().addItem(cup);
        cart().removeItem("tea", "s1");
        expect(lines()).toEqual(["cup@s1 x2"]);
    });

    it("removeItem of a line the cart does not hold changes nothing", () => {
        cart().addItem(cup);
        const before = cart().items;
        cart().removeItem("tea", "s1");
        cart().removeItem("cup", "s2");
        expect(cart().items).toBe(before);
    });

    it("removeLine drops the whole line whatever its quantity, and only that seller's", () => {
        cart().addItem({ ...tea, quantity: 5 });
        cart().addItem({ ...otherSellersTea, quantity: 5 });
        cart().addItem(cup);
        cart().removeLine("tea", "s1");
        expect(lines()).toEqual(["tea@s2 x5", "cup@s1 x2"]);
    });

    it("clearCart empties it", () => {
        cart().addItem(tea);
        cart().addItem(cup);
        cart().clearCart();
        expect(cart().items).toEqual([]);
    });

    it("is kept in the browser under this deployment's chain and Core address", () => {
        cart().addItem(tea);
        const key = `figaro-seller-cart:${activeChain.id}:${CONTRACTS.core.toLowerCase()}`;
        const kept = JSON.parse(localStorage.getItem(key) ?? "null") as { state: { items: unknown[] } } | null;
        expect(kept?.state.items).toEqual([tea]);
    });
});
