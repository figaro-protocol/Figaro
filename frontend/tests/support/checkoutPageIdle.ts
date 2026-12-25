/**
 * The checkout page with nothing under way: `./checkoutPageQuiet`, and beside
 * it no dispatch race, no approval to give and no swap funding. Import it
 * above the import of `CheckoutView`, in place of `./checkoutPageQuiet`; a
 * test that runs a race, an approval or a swap imports `./checkoutPageQuiet`
 * with the parts it leaves idle (`./checkoutNoRace`, `./checkoutNoApproval`)
 * and stands the rest in itself.
 */
import { vi } from "vitest";
import "./checkoutPageQuiet";
import "./checkoutNoRace";
import "./checkoutNoApproval";

vi.mock("@/app/(app)/s/checkout/_components/SwapFundingPanel", () => ({ SwapFundingPanel: () => null }));
