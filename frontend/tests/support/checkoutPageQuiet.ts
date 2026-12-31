/**
 * The checkout page's stand-ins that no test changes. Import this above the
 * import of `CheckoutView`; a stand-in some test replaces stays in the tests.
 */
import { vi } from "vitest";
import "./clauseSpecsLoaded";
import "./checkoutNoPanels";

vi.mock("@/lib/core/useTokenDecimals", async () => (await import("./tokenDecimalsMock")).tokenDecimalsMock(18));
