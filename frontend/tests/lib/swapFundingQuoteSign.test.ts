import { beforeEach, describe, expect, it, vi } from "vitest";

// Point the composition-address resolvers at fixed devnet-shaped addresses.
vi.mock("@/lib/composability/contracts", () => ({
    getWitnessSwapAndCommitCoordinator: () => "0x" + "c0".repeat(20),
}));
// The coordinator states its Permit2 and router.
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readSwapCoordinatorContracts: async () => ({ permit2: "0x" + "a2".repeat(20), router: "0x" + "d0".repeat(20) }),
}));

import { decodeFunctionData } from "viem";
import { hashCommitmentStruct, type Commitment } from "@figaro-protocol/sdk";
import { mockSwapVenueSwapAbi } from "../support/mockSwapVenueAbi";
import { privateKeyToAccount } from "viem/accounts";
import { carriedLegRefusal, quoteFundingLeg, signFundingLeg } from "@/lib/composability/swapFunding";
import { _resetSwapVenueCache_TESTING_ONLY } from "@/lib/composability/swapVenue";

/** The one commitment a signed leg funds, in the buyer's place. */
const COMMITMENT: Commitment = {
    processId: `0x${"00".repeat(32)}`,
    buyer: `0x${"0b".repeat(20)}`,
    seller: `0x${"05".repeat(20)}`,
    token: `0x${"22".repeat(20)}`,
    payment: 2500n,
    runningTotal: 2500n,
    checkoutHash: `0x${"c4".repeat(32)}`,
    salt: 1n,
    commitDeadline: 9_999_999_999n,
};
const BINDING = { commitment: COMMITMENT, role: "buyer" as const };

/**
 * Item 1 — Permit2 swap-leg confirmation. The confirm gate shows the quote's
 * maxInput BEFORE the wallet opens; signFundingLeg must bind that SAME quote,
 * so what the party reviewed is exactly what they witness-sign (shown == signed).
 */
describe("quoteFundingLeg → signFundingLeg (item 1)", () => {
    const publicClient = {
        // Venue rate 1:2 (num 1, den 2): one unit of input buys half a unit
        // of output, so the input for a bond is twice the bond. A 1:1 rate
        // would hide a swapped numerator and denominator.
        readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
            functionName === "rateNumerator" ? 1n : 2n,
        ),
    } as never;

    beforeEach(() => { vi.clearAllMocks(); _resetSwapVenueCache_TESTING_ONLY(); });

    it("signs the exact quote it produced — maxInput/nonce/swapData match", async () => {
        const quote = await quoteFundingLeg({
            publicClient,
            chainId: 31337,
            inputToken: ("0x" + "11".repeat(20)) as `0x${string}`,
            currency: ("0x" + "22".repeat(20)) as `0x${string}`,
            bondAmount: 5000n,
            deadline: 9_999_999_999n,
        });
        expect(quote.maxInput).toBe(10_000n); // 1:2 rate

        let signedMaxInput: bigint | null = null;
        let witness: { commitmentHash: string; role: number } | null = null;
        const leg = await signFundingLeg(quote, BINDING, async (typedData) => {
            // The witness the wallet would sign must carry the quoted maxInput.
            signedMaxInput = (typedData.message as { permitted: { amount: bigint } }).permitted.amount;
            witness = typedData.message.witness;
            return ("0x" + "ab".repeat(65)) as `0x${string}`;
        });

        expect(signedMaxInput).toBe(quote.maxInput);       // signed == shown
        // The leg is bound to the one commitment it funds, in the buyer's place.
        expect(witness).toMatchObject({ commitmentHash: hashCommitmentStruct(COMMITMENT), role: 0 });
        expect(leg.maxInput).toBe(quote.maxInput);
        expect(leg.permitNonce).toBe(quote.nonce);
        expect(leg.swapData).toBe(quote.swapData);
        expect(leg.enabled).toBe(true);
    });

    const leg = {
        chainId: 31337,
        inputToken: ("0x" + "11".repeat(20)) as `0x${string}`,
        currency: ("0x" + "22".repeat(20)) as `0x${string}`,
        bondAmount: 5000n,
        deadline: 9_999_999_999n,
    };
    const MOCK_SWAP = mockSwapVenueSwapAbi();

    it("with no margin chosen, the cap carries the venue's own margin (0 on the devnet venue) and the quote says so", async () => {
        const quote = await quoteFundingLeg({ publicClient, ...leg });
        expect(quote.slippageBps).toBe(0);
        expect(quote.maxInput).toBe(10_000n);
    });

    it("the party's chosen margin sets the cap, the rebuilt route, and the witness the party signs", async () => {
        const quote = await quoteFundingLeg({ publicClient, ...leg, slippageBps: 250 });
        expect(quote.slippageBps).toBe(250);
        expect(quote.maxInput).toBe(10_250n); // 10000 + 2.5%
        // The route the witness binds spends the same cap.
        const { args } = decodeFunctionData({ abi: MOCK_SWAP, data: quote.swapData });
        expect((args as readonly unknown[])[2]).toBe(10_250n);

        let signed: { permitted: { amount: bigint }; witness: { swapDataHash?: unknown } } | null = null;
        const signedLeg = await signFundingLeg(quote, BINDING, async (typedData) => {
            signed = typedData.message as never;
            return ("0x" + "ab".repeat(65)) as `0x${string}`;
        });
        expect(signed!.permitted.amount).toBe(10_250n);
        expect(signedLeg.maxInput).toBe(10_250n);
        expect(signedLeg.swapData).toBe(quote.swapData);
    });

    it("refuses a margin below 0 or above the 10% cap, and builds no quote", async () => {
        await expect(quoteFundingLeg({ publicClient, ...leg, slippageBps: -1 })).rejects.toThrow(/out of range/);
        await expect(quoteFundingLeg({ publicClient, ...leg, slippageBps: 1_001 })).rejects.toThrow(/out of range/);
    });
});

/**
 * A leg already signed, relayed to whoever broadcasts: Permit2 checks it with
 * `spender` the coordinator that sends the transaction. The commitment names
 * no coordinator, so the broadcaster's browser may name another one than the
 * signer's; the leg is checked against the coordinator this browser names
 * (here the deployment record's, 0xc0…, with Permit2 0xa2… and router 0xd0…).
 */
describe("carriedLegRefusal — a relayed leg against this browser's coordinator", () => {
    const BUYER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
    const commitment: Commitment = { ...COMMITMENT, buyer: BUYER.address };
    const THIS_COORDINATOR = ("0x" + "c0".repeat(20)) as `0x${string}`;
    const OTHER_COORDINATOR = ("0x" + "ee".repeat(20)) as `0x${string}`;
    const getCode = vi.fn(async (): Promise<`0x${string}` | undefined> => undefined);
    const client = { readContract: vi.fn(), getCode } as never;

    async function legSignedFor(coordinator: `0x${string}`) {
        return signFundingLeg({
            inputToken: ("0x" + "11".repeat(20)) as `0x${string}`, currency: commitment.token, router: ("0x" + "d0".repeat(20)) as `0x${string}`,
            slippageBps: 0, maxInput: 5_100n, nonce: 77n, deadline: 9_999_999_999n, chainId: 31337,
            permit2: ("0x" + "a2".repeat(20)) as `0x${string}`, coordinator, swapData: "0xbeef",
        }, { commitment, role: "buyer" }, (typedData) => BUYER.signTypedData(typedData));
    }

    beforeEach(() => { getCode.mockReset(); getCode.mockResolvedValue(undefined); });

    it("passes a leg the buyer signed for this browser's coordinator", async () => {
        expect(await carriedLegRefusal(client, 31337, commitment, await legSignedFor(THIS_COORDINATOR), "buyer")).toBeNull();
    });

    it("passes no leg, and a disabled one, with nothing read", async () => {
        expect(await carriedLegRefusal(client, 31337, commitment, undefined, "buyer")).toBeNull();
        expect(await carriedLegRefusal(client, 31337, commitment, { ...(await legSignedFor(OTHER_COORDINATOR)), enabled: false }, "buyer")).toBeNull();
        expect(getCode).not.toHaveBeenCalled();
    });

    it("refuses a leg the buyer signed for another coordinator, and names the one this browser sends through", async () => {
        const refusal = await carriedLegRefusal(client, 31337, commitment, await legSignedFor(OTHER_COORDINATOR), "buyer");
        expect(refusal).toMatch(/buyer's swap leg was not signed for the swap coordinator this browser names/);
        expect(refusal).toContain(THIS_COORDINATOR);
        expect(refusal).toMatch(/nothing was signed or sent/);
    });

    it("refuses a leg signed for another commitment, since the witness binds the one it funds", async () => {
        const leg = await legSignedFor(THIS_COORDINATOR);
        expect(await carriedLegRefusal(client, 31337, { ...commitment, salt: 2n }, leg, "buyer")).not.toBeNull();
    });

    it("leaves a buyer whose address holds code to the transaction's own dry run, since Permit2 asks that code", async () => {
        getCode.mockResolvedValue("0xef0100" as `0x${string}`);
        expect(await carriedLegRefusal(client, 31337, commitment, await legSignedFor(OTHER_COORDINATOR), "buyer")).toBeNull();
    });
});
