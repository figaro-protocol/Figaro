/**
 * The checkout page with no dispatch race: the hook answers no result and the
 * panel draws nothing. One of the parts of `./checkoutPageIdle`, for a test
 * that stands in the page's other parts itself.
 */
import { vi } from "vitest";

vi.mock("@/lib/checkout/dispatchRace", () => ({ useDispatchRace: () => ({ result: null }), postToAgentEndpoint: vi.fn() }));
vi.mock("@/components/runtime/DispatchRacePanel", () => ({ DispatchRacePanel: () => null }));
