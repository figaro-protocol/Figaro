/**
 * `MemberDetailView` with what its catalog does not depend on stood in: no
 * wallet in the checkout, no resolution history read or shown, no agent
 * identity, no logo, no belonging rosette (MemberBelonging.test.tsx renders
 * it). The registered-catalogs read answers `detail.catalogs` and the cart
 * holds `detail.cart`; a test sets both. `testSeller` is the catalog of the
 * one seller these tests show, and `pizza` its first item.
 */
import { vi } from "vitest";
import type { MemberCatalog } from "@/lib/registries/types";
import { SELLER } from "./parties";

export const detail = {
    /** What the read of the registered catalogs answers. */
    catalogs: undefined as unknown,
    /** The cart's lines. */
    cart: [] as unknown[],
};

/** "Test Seller" at `SELLER`, with no item and no token unless given. */
export function testSeller(over: Partial<MemberCatalog> = {}): MemberCatalog {
    return { name: "Test Seller", description: "", specialty: "", address: SELLER, items: [], acceptedTokens: [], ...over };
}

/** The seller's "Pizza" in "Mains", at the price given. */
export const pizza = (price: string) => ({ id: "a", name: "Pizza", description: "", price, category: "Mains", available: true });

vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => ({ read: detail.catalogs }) }));
vi.mock("@/lib/checkout/cartStore", () => ({
    useCartStore: () => ({ items: detail.cart, addItem: vi.fn(), removeItem: vi.fn(), clearCart: vi.fn() }),
}));
vi.mock("@/components/modules/MemberBrandingModule", () => ({ MemberLogo: () => null }));

vi.mock("@/lib/checkout", () => ({ useCommerce: () => ({ address: undefined }) }));
vi.mock("@/lib/registries/useMemberResolutionHistory", () => ({
    useMemberResolutionHistory: () => ({ resolutionHistory: null, isLoading: false }),
}));
vi.mock("@/components/members/MemberAgentIdentity", () => ({ MemberAgentIdentity: () => null }));
vi.mock("@/components/runtime/MemberResolutionHistory", () => ({ MemberResolutionHistory: () => null }));
vi.mock("@/components/members/MemberBelonging", () => ({ MemberBelonging: () => null }));
