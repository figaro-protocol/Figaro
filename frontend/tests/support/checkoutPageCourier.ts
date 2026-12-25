/**
 * The checkout of a kitchen's meal whose design has a second order, the
 * courier's, before any wallet connects and before the token is read:
 * `./checkoutPageIdle`, and beside it the two catalogs, the design of two
 * orders, the idle order flow and the walk's measure refusals. Import it above
 * the import of `CheckoutView`, and in `beforeEach` call
 * `resetCourierCheckout` of `./checkoutPageMock`, then set what the test
 * changes on its `courierCheckout`. The test stands in the SDK's plan of the
 * sub-order (`courierSubOrderSdkMock`) and the cart itself.
 */
import { vi } from "vitest";
import "./checkoutPageIdle";

vi.mock("wagmi", async () => (await import("./wagmiMock")).wagmiMock());
vi.mock("@/lib/registries/useRegisteredCatalogs", async () => {
    const { catalogsMock, kitchen, courier, courierCheckout } = await import("./checkoutPageMock");
    return catalogsMock(kitchen(), courier(() => courierCheckout.courierItems));
});
vi.mock("@/lib/registries/useMemberBoundProcessDesigns", async () => (await import("./checkoutPageMock")).twoOrderDesignMock());
vi.mock("@/lib/checkout", async () => (await import("./checkoutPageMock")).checkoutMock());
vi.mock("@/lib/checkout/processDesignCheckout", async (importOriginal) => {
    const { courierCheckout } = await import("./checkoutPageMock");
    return {
        ...(await importOriginal<typeof import("@/lib/checkout/processDesignCheckout")>()),
        checkoutMeasureRefusals: () => courierCheckout.measureRefusals,
    };
});
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: undefined }) }));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "pending" }, refetch: () => {} }) }));
