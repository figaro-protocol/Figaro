/**
 * The commit's send, stood in: `commitSignedOrder` is a spy that answers a
 * transaction hash and sends nothing. Import it above the import of the flow,
 * clear it before each test, and give it another answer with
 * `mockImplementation`.
 */
import { vi } from "vitest";
import type { Commitment, Hex } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";

export const commitSignedOrder = vi.fn(
    async (_args: { payload: CommitmentPayload; commit: (c: Commitment, buyerSig: Hex, sellerSig: Hex) => Promise<Hex> }): Promise<Hex> => `0x${"cc".repeat(32)}`,
);

vi.mock("@/lib/core/orderCommitted", () => ({ commitSignedOrder: (args: Parameters<typeof commitSignedOrder>[0]) => commitSignedOrder(args) }));
