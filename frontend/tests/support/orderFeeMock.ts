/**
 * The order fee's quote, stood in for the tests of the commit flow: the
 * confirm before a direct-path send carries this confirmation, and the tests
 * of the fee itself are `tests/lib/orderFeeSend.test.tsx` and
 * `tests/components/AgreementPreviewModalOrderFee.test.tsx`.
 *
 *     vi.mock("@/lib/fee/orderFee", async () => (await import("../support/orderFeeMock")).orderFeeMock());
 */
import type { OrderFeeConfirmation } from "@/lib/fee/orderFee";

export const FEE_CONFIRMATION: OrderFeeConfirmation = { feeWei: 1_000n, shares: [], checks: [] };

export async function orderFeeMock() {
    const actual = await import("@/lib/fee/orderFee");
    return { ...actual, quoteOrderFee: async () => FEE_CONFIRMATION };
}
