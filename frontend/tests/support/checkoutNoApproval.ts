/**
 * The checkout page with no approval to give: the allowance is known and
 * covers every amount, and nothing runs through the approve-then-act hook.
 * One of the parts of `./checkoutPageIdle`, for a test that stands in the
 * page's other parts itself.
 */
import { vi } from "vitest";

vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false, allowanceKnown: true }) }));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ runWithApproval: vi.fn() }) }));
