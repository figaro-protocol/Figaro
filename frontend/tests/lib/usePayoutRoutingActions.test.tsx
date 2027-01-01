/**
 * usePayoutRoutingActions — the payout split goes to the contract the seller
 * named in this browser, and to no other.
 *
 * - Any contract whose code answers a registered split interface is named
 *   and used with no change to code: the approval and the split go to the
 *   address the setting holds, whichever it is.
 * - Code that no registered reader answers is refused before anything is
 *   written.
 * - An address that holds no code is refused before anything is written: no
 *   approval is asked.
 * - The split is decided by one read of the contract's code before the
 *   approval, never by a second read that could answer otherwise.
 * - With none named, nothing routes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const w = vi.hoisted(() => ({
    address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as `0x${string}`,
    code: {} as Record<string, `0x${string}` | undefined>,
    client: {} as Record<string, unknown>,
    write: undefined as unknown as ReturnType<typeof import("vitest").vi.fn>,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => w.address, client: () => w.client }, {
    useWriteContract: () => ({ writeContractAsync: w.write }),
}));

import { usePayoutRoutingActions } from "@/lib/composability/usePayoutRoutingActions";
import { writePayoutRoutingContract } from "@/lib/composability/payoutRoutingSetting";
import { RECIPIENT } from "../support/parties";
import { TX, writeClient } from "../support/writeSiteMock";

const TOKEN = "0x00000000000000000000000000000000000007ed" as const;
/** Two different contracts that both take a split the way Disperse does. */
const FIRST = "0x00000000000000000000000000000000000d1501" as const;
const SECOND = "0x000000000000000000000000000000000000beef" as const;
/** Code that pushes the selector of `disperseToken(address,address[],uint256[])`,
 *  as a dispatcher does: it answers the reader registered by default. */
const SPLIT_BY_ARRAYS_CODE = "0x6080604052600436106100295760003560e01c8063c73a2d601461002e575b600080fd5b" as `0x${string}`;

beforeEach(() => {
    window.localStorage.clear();
    w.code = { [FIRST.toLowerCase()]: SPLIT_BY_ARRAYS_CODE, [SECOND.toLowerCase()]: SPLIT_BY_ARRAYS_CODE };
    w.write = vi.fn(async () => TX);
    w.client = writeClient({
        chain: { id: 31337 },
        getCode: vi.fn(async ({ address }: { address: string }) => w.code[address.toLowerCase()]),
        readContract: vi.fn(async () => 0n),
    });
});

/** The writes the wallet was asked for, as (address, function, args). */
const writes = () => w.write.mock.calls.map(([call]) => {
    const { address, functionName, args } = call as { address: string; functionName: string; args: unknown[] };
    return { address: address.toLowerCase(), functionName, args };
});

async function route() {
    const { result } = renderHook(() => usePayoutRoutingActions());
    return act(() => result.current.routeTokenPayout(TOKEN, [{ recipient: RECIPIENT, amount: 5n }]));
}

describe("usePayoutRoutingActions — the seller's own payout-routing contract", () => {
    it("routes through whichever contract answering the default split interface the seller named", async () => {
        for (const contract of [FIRST, SECOND]) {
            w.write.mockClear();
            expect(writePayoutRoutingContract(contract)).toBe(true);
            await expect(route()).resolves.toBe(TX);
            expect(writes()).toEqual([
                { address: TOKEN.toLowerCase(), functionName: "approve", args: [contract, 5n] },
                { address: contract.toLowerCase(), functionName: "disperseToken", args: [TOKEN, [RECIPIENT], [5n]] },
            ]);
        }
    });

    it("asks no approval when the named address holds no code", async () => {
        w.code[SECOND.toLowerCase()] = "0x";
        writePayoutRoutingContract(SECOND);
        await expect(route()).rejects.toThrow(/No contract is deployed at/);
        expect(w.write).not.toHaveBeenCalled();
        expect(w.client.simulateContract).not.toHaveBeenCalled();
    });

    it("asks no approval when no registered reader answers the named code", async () => {
        w.code[SECOND.toLowerCase()] = "0x6080604052";
        writePayoutRoutingContract(SECOND);
        await expect(route()).rejects.toThrow(/answers no split interface/);
        expect(w.write).not.toHaveBeenCalled();
    });

    it("reads the named contract's code once when it opens and once before the approval", async () => {
        writePayoutRoutingContract(FIRST);
        await route();
        expect(w.client.getCode).toHaveBeenCalledTimes(2);
    });

    it("routes nothing with no contract named", async () => {
        await expect(route()).rejects.toThrow(/No payout-routing contract is named/);
        expect(w.write).not.toHaveBeenCalled();
    });

    it("keeps one contract per chain", () => {
        writePayoutRoutingContract(FIRST, 11155111);
        writePayoutRoutingContract(SECOND, 1);
        const { result } = renderHook(() => usePayoutRoutingActions());
        // The page's chain in this suite is the devnet, where none is named.
        expect(result.current.contract).toBeNull();
    });
});
