/**
 * The checkout page with nothing under way: `./checkoutPageQuiet`, and beside
 * it no dispatch race, no approval to give and no swap funding. Import it
 * above the import of `CheckoutView`, in place of `./checkoutPageQuiet`; a
 * test that runs a race, an approval or a swap imports `./checkoutPageQuiet`
 * and stands those in itself.
 */
import { vi } from "vitest";
import "./checkoutPageQuiet";

vi.mock("@/lib/checkout/dispatchRace", () => ({ useDispatchRace: () => ({ result: null }), postToAgentEndpoint: vi.fn() }));
vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false, allowanceKnown: true }) }));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ runWithApproval: vi.fn() }) }));
vi.mock("@/components/runtime/DispatchRacePanel", () => ({ DispatchRacePanel: () => null }));
vi.mock("@/app/(app)/s/checkout/_components/SwapFundingPanel", () => ({ SwapFundingPanel: () => null }));
