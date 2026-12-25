/**
 * The composition a funding leg is quoted and signed under in the unit
 * tests: the swap coordinator at a fixed devnet-shaped address, the Permit2
 * and the router that coordinator states, and the one commitment a signed
 * leg funds. Import it above `@/lib/composability/swapFunding`.
 */
import { vi } from "vitest";
import { madeUpCommitment } from "./madeUpCommitment";

/** The one commitment a signed leg funds, in the buyer's place. */
export const COMMITMENT = madeUpCommitment({
    buyer: `0x${"0b".repeat(20)}`, seller: `0x${"05".repeat(20)}`, token: `0x${"22".repeat(20)}`,
    payment: 2500n, runningTotal: 2500n, checkoutHash: `0x${"c4".repeat(32)}`, commitDeadline: 9_999_999_999n,
});

/** The leg that commitment's bond is funded through: 5000 of its token, bought with another on the local chain. */
export const FUNDING_LEG = {
    chainId: 31337,
    inputToken: `0x${"11".repeat(20)}`,
    currency: COMMITMENT.token,
    bondAmount: 5000n,
    deadline: 9_999_999_999n,
} as const;

vi.mock("@/lib/composability/contracts", () => ({
    getWitnessSwapAndCommitCoordinator: () => "0x" + "c0".repeat(20),
}));
// The coordinator states its Permit2 and router.
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readSwapCoordinatorContracts: async () => ({ permit2: "0x" + "a2".repeat(20), router: "0x" + "d0".repeat(20) }),
}));
