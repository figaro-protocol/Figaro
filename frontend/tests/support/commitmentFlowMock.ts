/**
 * The one stand-in for `@/lib/checkout/orderCommitmentFlow` on a page that
 * signs and sends nothing: the flow is idle, each of its acts is a spy, and
 * the module's reads answer an order with no signing inputs, no followed
 * order and a seller whose binding holds. From an async factory, as Vitest
 * hoists `vi.mock`:
 *
 *     vi.mock("@/lib/checkout/orderCommitmentFlow", async () => (await import("../support/commitmentFlowMock")).idleCommitmentFlowMock());
 *
 * `acts` replaces the acts a test records or answers (`commitOrder`,
 * `acceptOrder`, …). Importing it registers no stand-in.
 */
import { vi } from "vitest";

export function idleCommitmentFlowMock(acts: Record<string, unknown> = {}) {
    return {
        useOrderCommitmentFlow: () => ({
            step: "idle", error: null, acceptOrder: vi.fn(), reset: vi.fn(),
            counterSignAndReturn: vi.fn(), quoteAndReturn: vi.fn(), commitOrder: vi.fn(),
            ...acts,
        }),
        readSigningInputs: async () => null,
        readFollowedOrders: async () => [],
        readSellerBinding: async () => ({ ok: true }),
        commitBroadcastCall: () => null,
    };
}
