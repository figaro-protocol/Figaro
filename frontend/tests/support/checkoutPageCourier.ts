/**
 * The checkout of a kitchen's meal whose design has a second order, the
 * courier's, before any wallet connects and before the token is read:
 * `./checkoutPageIdle`, and beside it the two catalogs, the design of two
 * orders, the idle order flow and the walk's measure refusals. Import it above
 * the import of `CheckoutView` and set `courierCheckout` in `beforeEach`.
 * The test stands in the SDK's plan of the sub-order and the cart itself.
 */
import { vi } from "vitest";
import "./checkoutPageIdle";

/** What each test sets: the courier's catalog items, which the sub-order is
 *  priced from, and the walk's own measure refusals as the page reads them
 *  before the click (computed over a real spec in
 *  tests/lib/catalogueMeasuresWalk.test.ts). */
export const courierCheckout = {
    courierItems: [] as Array<Record<string, unknown>>,
    measureRefusals: [] as string[],
};

vi.mock("wagmi", async () => (await import("./wagmiMock")).wagmiMock());
vi.mock("@/lib/registries/useRegisteredCatalogs", async () => {
    const { catalogsMock, kitchen, courier } = await import("./checkoutPageMock");
    return catalogsMock(kitchen(), courier(() => courierCheckout.courierItems));
});
vi.mock("@/lib/registries/useMemberBoundAssemblies", async () => (await import("./checkoutPageMock")).twoOrderDesignMock());
vi.mock("@/lib/checkout", async () => (await import("./checkoutPageMock")).checkoutMock());
vi.mock("@/lib/checkout/assemblyCheckout", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/assemblyCheckout")>()),
    checkoutMeasureRefusals: () => courierCheckout.measureRefusals,
}));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: undefined }) }));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "pending" }, refetch: () => {} }) }));
