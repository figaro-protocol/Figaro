/**
 * commitBroadcastCall — the direct-path broadcast of a fully signed order, as the
 * send routes it and as a page prices its gas before the send: FigaroCore's
 * `commit` for a plain order, the coordinator's `swapAndCommit` for an order
 * carrying an enabled funding leg, and no call without both signatures, an
 * account, or a coordinator for a funded order.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DISABLED_SWAP_FUNDING_LEG, type SwapFundingLeg } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";

const K = vi.hoisted(() => ({ coordinator: "0x00000000000000000000000000000000000000c0" as `0x${string}` | null }));
vi.mock("@/lib/composability/contracts", () => ({ getWitnessSwapAndCommitCoordinator: () => K.coordinator }));
vi.mock("@/lib/core/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/contracts")>()),
    CONTRACTS: { core: "0x00000000000000000000000000000000000000e1" },
    CORE_ABI: [],
}));

import { broadcastFundingLegs, commitBroadcastCall } from "@/lib/checkout/orderCommitmentFlow";

const ACCOUNT = "0x00000000000000000000000000000000000000aa" as const;
const COMMITMENT = { processId: "0x00", buyer: "0x01", seller: "0x02", token: "0x03", payment: 5n, runningTotal: 5n, checkoutHash: "0x04", salt: "0x05", commitDeadline: 9n };
const LEG = { ...DISABLED_SWAP_FUNDING_LEG, enabled: true, maxInput: 7n } as SwapFundingLeg;

function payload(over: Partial<CommitmentPayload> = {}): CommitmentPayload {
    return { commitment: COMMITMENT, agreement: {}, buyerSig: "0xb1", sellerSig: "0x51", ...over } as unknown as CommitmentPayload;
}

beforeEach(() => {
    K.coordinator = "0x00000000000000000000000000000000000000c0";
});

describe("commitBroadcastCall — the call a direct-path broadcast sends", () => {
    it("is FigaroCore's commit for an order with no funding leg", () => {
        const call = commitBroadcastCall(payload(), ACCOUNT);
        expect(call).toMatchObject({ address: "0x00000000000000000000000000000000000000e1", functionName: "commit", args: [COMMITMENT, "0xb1", "0x51"], account: ACCOUNT });
    });

    it("is the coordinator's swapAndCommit for an order carrying the buyer's enabled leg", () => {
        const call = commitBroadcastCall(payload({ buyerFunding: LEG }), ACCOUNT);
        expect(call).toMatchObject({
            address: "0x00000000000000000000000000000000000000c0",
            functionName: "swapAndCommit",
            args: [COMMITMENT, "0xb1", "0x51", LEG, DISABLED_SWAP_FUNDING_LEG],
            account: ACCOUNT,
        });
    });

    it("is the coordinator's swapAndCommit carrying the seller's leg signed at accept", () => {
        const call = commitBroadcastCall(payload(), ACCOUNT, LEG);
        expect(call).toMatchObject({
            address: "0x00000000000000000000000000000000000000c0",
            functionName: "swapAndCommit",
            args: [COMMITMENT, "0xb1", "0x51", DISABLED_SWAP_FUNDING_LEG, LEG],
            account: ACCOUNT,
        });
    });

    it("is FigaroCore's commit for a leg the payload carries disabled", () => {
        expect(commitBroadcastCall(payload({ buyerFunding: DISABLED_SWAP_FUNDING_LEG }), ACCOUNT)?.functionName).toBe("commit");
    });

    it("is no call without both signatures or without an account", () => {
        expect(commitBroadcastCall(payload({ sellerSig: undefined }), ACCOUNT)).toBeNull();
        expect(commitBroadcastCall(payload({ buyerSig: undefined }), ACCOUNT)).toBeNull();
        expect(commitBroadcastCall(payload(), undefined)).toBeNull();
    });

    it("is no call for a funded order where no coordinator is configured", () => {
        K.coordinator = null;
        expect(commitBroadcastCall(payload({ buyerFunding: LEG }), ACCOUNT)).toBeNull();
    });
});

describe("broadcastFundingLegs — the legs a broadcast carries", () => {
    it("keeps each enabled leg and none that is disabled", () => {
        expect(broadcastFundingLegs({})).toBeNull();
        expect(broadcastFundingLegs({ buyerFunding: DISABLED_SWAP_FUNDING_LEG }, DISABLED_SWAP_FUNDING_LEG)).toBeNull();
        expect(broadcastFundingLegs({ buyerFunding: DISABLED_SWAP_FUNDING_LEG }, LEG)).toEqual({ seller: LEG });
        expect(broadcastFundingLegs({ buyerFunding: LEG })).toEqual({ buyer: LEG });
    });
});
