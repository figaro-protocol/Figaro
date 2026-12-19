/**
 * The parts of /sign and of the /orders accept card that no test of them
 * changes: the reads around the order that answer with nothing in the way of
 * the act. Import it before the page:
 *
 *     import "../support/signPageQuiet";
 *     import SignPage from "@/app/(app)/sign/page";
 */
import { vi } from "vitest";

vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/lib/core/useTokenBalance", () => ({
    default: () => ({ read: { status: "present", value: 10n ** 30n }, refetch: () => undefined }),
}));
vi.mock("@/lib/core/useTokenApproval", () => ({
    default: () => ({
        needsApproval: () => false, allowanceKnown: true, isAllowanceRefetching: false,
        isApprovePending: false, isApproveConfirming: false, isApproveSuccess: false, isApproveError: false,
        allowance: undefined, approve: () => undefined,
    }),
}));
vi.mock("@/lib/checkout/orderPendingSellerSignature", () => ({
    useCommitmentPayloadInbox: () => ({ entries: [], status: "idle", error: null }),
    // The chain read of which orders are committed has answered: none is.
    useIsUncommitted: () => ({ isUncommitted: () => true, known: true }),
}));
vi.mock("@/components/runtime/AgreementReview", () => ({ AgreementReview: () => null, pricedLineItems: () => ({ lines: [], sum: null }) }));
// A link carries a sealed order, and its order id is read under the Core.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("./contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: "0x1111111111111111111111111111111111111111", batchVerifier: "" } }));
